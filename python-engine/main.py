"""
CodeCompass — Python FastAPI AST & Hybrid Drift Analysis Engine
100% local, zero paid API keys required.

Modules (aligned with CodeCompass architecture):
  - Module 1: Code Analyzer (Python `ast` extractor)
  - Module 2: Documentation Parser (Markdown line-by-line claim extractor)
  - Module 3: Traceability Linker (exact, normalized, and fuzzy token matching)
  - Module 4A: Structural Drift Detector (params, ghost symbols, undocumented public code)
  - Module 4B: Semantic Drift Detector (default value mismatches, return/exception contradictions)
  - Incremental SHA-256 Hashing for efficient change-triggered re-analysis
"""

from __future__ import annotations

import ast
import difflib
import hashlib
import re
from typing import Any, Dict, List, Optional, Tuple

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

app = FastAPI(
    title="CodeCompass Analysis Engine",
    description="AST Parsing, Markdown Extraction, Bidirectional Traceability Linking, and Hybrid Drift Detection",
    version="1.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# Request / Response Models
# ---------------------------------------------------------------------------


class FileItem(BaseModel):
    path: str
    content: str


class AnalyzeRequest(BaseModel):
    repo_id: str
    files: List[FileItem] = Field(default_factory=list)
    previous_hashes: Dict[str, str] = Field(default_factory=dict)
    enable_llm: bool = False


# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------

STOP_WORDS = {
    "the", "and", "for", "with", "from", "that", "this", "into", "when", "where",
    "returns", "return", "raises", "raise", "default", "defaults", "true", "false",
    "none", "null", "self", "cls", "args", "kwargs", "param", "params", "parameter",
    "parameters", "example", "usage", "note", "api", "overview", "installation",
    "install", "run", "python", "pip", "npm", "node", "git", "http", "https",
    "json", "yaml", "toml", "env", "readme", "license", "version", "setup",
}

COMMON_BUILTINS_OR_NOISE = {
    "int", "str", "float", "bool", "dict", "list", "set", "tuple", "bytes",
    "none", "null", "true", "false", "any", "optional", "union", "callable",
    "print", "len", "range", "type", "isinstance", "enumerate", "zip", "map",
    "filter", "sum", "min", "max", "sorted", "open", "get", "post", "put",
    "patch", "delete", "head", "options", "pip", "python", "uvicorn", "node",
    "npm", "pytest", "curl", "docker", "env", "json", "http", "https", "url",
    "id", "ok", "error", "warning", "info", "debug", "valueerror", "typeerror",
    "keyerror", "runtimeerror", "exception", "permissionerror", "indexerror",
    "attributeerror", "notimplementederror", "zerodivisionerror", "oserror",
    "ioerror", "filenotfounderror", "timeouterror", "connectionerror",
    "jwt", "sha256", "utf-8", "hs256", "rs256", "uuid", "iso", "utc",
}

TYPE_ALIAS_MAP = {
    "str": "str",
    "string": "str",
    "text": "str",
    "int": "int",
    "integer": "int",
    "number": "number",
    "float": "float",
    "bool": "bool",
    "boolean": "bool",
    "flag": "bool",
    "dict": "dict",
    "dictionary": "dict",
    "mapping": "dict",
    "object": "dict",
    "json": "dict",
    "list": "list",
    "array": "list",
    "sequence": "list",
    "tuple": "tuple",
    "set": "set",
    "none": "none",
    "null": "none",
    "void": "none",
    "nothing": "none",
    "bytes": "bytes",
}

UNIT_MULTIPLIERS = {
    "s": 1, "sec": 1, "secs": 1, "second": 1, "seconds": 1,
    "m": 60, "min": 60, "mins": 60, "minute": 60, "minutes": 60,
    "h": 3600, "hr": 3600, "hrs": 3600, "hour": 3600, "hours": 3600,
    "d": 86400, "day": 86400, "days": 86400,
}


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def normalize_symbol(name: str) -> str:
    cleaned = name.strip().strip("`").strip()
    cleaned = re.sub(r"\(.*\)$", "", cleaned)
    cleaned = cleaned.split(".")[-1]
    return re.sub(r"[^a-z0-9]", "", cleaned.lower())


def split_identifier_tokens(text: str) -> List[str]:
    text = re.sub(r"([a-z0-9])([A-Z])", r"\1 \2", text)
    tokens = re.findall(r"[a-zA-Z0-9]+", text.lower())
    return [t for t in tokens if len(t) > 1 and t not in STOP_WORDS]


def safe_unparse(node: Optional[ast.AST]) -> str:
    if node is None:
        return ""
    try:
        return ast.unparse(node)
    except Exception:
        return ""


def normalize_value(raw: str) -> str:
    val = str(raw).strip().rstrip(".,;)")
    if (val.startswith('"') and val.endswith('"')) or (val.startswith("'") and val.endswith("'")):
        return val[1:-1].strip().lower()
    lower = val.lower()
    if lower in ("true", "false", "none"):
        return lower
    if lower == "null":
        return "none"
    # Normalize numeric literals (e.g., 30.0 -> 30)
    try:
        f = float(lower)
        if f.is_integer():
            return str(int(f))
        return str(f)
    except ValueError:
        pass
    return lower


def format_code_signature(
    name: str,
    kind: str,
    params: List[Dict[str, Any]],
    return_annotation: str,
) -> str:
    if kind == "class":
        return f"class {name}"
    parts: List[str] = []
    for p in params:
        s = p["name"]
        if p.get("annotation"):
            s += f": {p['annotation']}"
        if p.get("default") is not None:
            s += f" = {p['default']}"
        parts.append(s)
    prefix = "async def " if kind == "async_function" else "def "
    sig = f"{prefix}{name}({', '.join(parts)})"
    if return_annotation:
        sig += f" -> {return_annotation}"
    return sig


def build_unified_diff(
    doc_file: str,
    line_no: int,
    old_line: str,
    new_line: str,
) -> str:
    old_lines = old_line.splitlines() if old_line else [""]
    new_lines = new_line.splitlines() if new_line else [""]
    old_count = len(old_lines)
    new_count = len(new_lines)
    header = (
        f"--- a/{doc_file}\n"
        f"+++ b/{doc_file}\n"
        f"@@ -{line_no},{old_count} +{line_no},{new_count} @@"
    )
    body = [f"- {l}" for l in old_lines] + [f"+ {l}" for l in new_lines]
    return "\n".join([header] + body)


def infer_return_type_cue(node: ast.AST) -> str:
    if isinstance(node, ast.Constant):
        if node.value is None:
            return "none"
        if isinstance(node.value, bool):
            return "bool"
        if isinstance(node.value, int):
            return "int"
        if isinstance(node.value, float):
            return "float"
        if isinstance(node.value, str):
            return "str"
        if isinstance(node.value, bytes):
            return "bytes"
    if isinstance(node, ast.Dict) or isinstance(node, ast.DictComp):
        return "dict"
    if isinstance(node, ast.List) or isinstance(node, ast.ListComp):
        return "list"
    if isinstance(node, ast.Tuple):
        return "tuple"
    if isinstance(node, ast.Set) or isinstance(node, ast.SetComp):
        return "set"
    if isinstance(node, ast.JoinedStr):
        return "str"
    return safe_unparse(node)[:60]


# ---------------------------------------------------------------------------
# Module 1 — Python AST Code Analyzer
# ---------------------------------------------------------------------------


def extract_params(args: ast.arguments) -> List[Dict[str, Any]]:
    params: List[Dict[str, Any]] = []

    positional = list(args.posonlyargs) + list(args.args)
    defaults = [None] * (len(positional) - len(args.defaults)) + list(args.defaults)

    for arg_node, default_node in zip(positional, defaults):
        params.append(
            {
                "name": arg_node.arg,
                "default": safe_unparse(default_node) if default_node is not None else None,
                "annotation": safe_unparse(arg_node.annotation),
                "kind": "positional",
            }
        )

    if args.vararg is not None:
        params.append(
            {
                "name": f"*{args.vararg.arg}",
                "default": None,
                "annotation": safe_unparse(args.vararg.annotation),
                "kind": "vararg",
            }
        )

    for arg_node, default_node in zip(args.kwonlyargs, args.kw_defaults):
        params.append(
            {
                "name": arg_node.arg,
                "default": safe_unparse(default_node) if default_node is not None else None,
                "annotation": safe_unparse(arg_node.annotation),
                "kind": "kwonly",
            }
        )

    if args.kwarg is not None:
        params.append(
            {
                "name": f"**{args.kwarg.arg}",
                "default": None,
                "annotation": safe_unparse(args.kwarg.annotation),
                "kind": "kwarg",
            }
        )

    return params


def extract_behavior_cues(func_node: ast.AST) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """Extract return expressions and raise statements without recursing into nested defs."""
    returns: List[Dict[str, Any]] = []
    raises: List[Dict[str, Any]] = []

    def walk_body(nodes: List[ast.AST]) -> None:
        for stmt in nodes:
            if isinstance(stmt, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                continue
            if isinstance(stmt, ast.Return):
                val_str = safe_unparse(stmt.value) if stmt.value is not None else "None"
                val_cue = infer_return_type_cue(stmt.value) if stmt.value is not None else "none"
                returns.append(
                    {
                        "line": getattr(stmt, "lineno", 0),
                        "expression": val_str[:120],
                        "type_cue": val_cue,
                    }
                )
            elif isinstance(stmt, ast.Raise):
                exc_name = "re-raise"
                if stmt.exc is not None:
                    if isinstance(stmt.exc, ast.Call):
                        exc_name = safe_unparse(stmt.exc.func)
                    else:
                        exc_name = safe_unparse(stmt.exc)
                raises.append(
                    {
                        "line": getattr(stmt, "lineno", 0),
                        "exception": exc_name,
                        "raw": safe_unparse(stmt)[:120],
                    }
                )
            for child_field in ("body", "orelse", "finalbody"):
                child = getattr(stmt, child_field, None)
                if isinstance(child, list):
                    walk_body(child)
            handlers = getattr(stmt, "handlers", None)
            if isinstance(handlers, list):
                for h in handlers:
                    walk_body(getattr(h, "body", []))
            cases = getattr(stmt, "cases", None)
            if isinstance(cases, list):
                for c in cases:
                    walk_body(getattr(c, "body", []))

    walk_body(getattr(func_node, "body", []))
    return returns, raises


def parse_python_file(path: str, content: str) -> List[Dict[str, Any]]:
    units: List[Dict[str, Any]] = []
    lines = content.splitlines()
    try:
        tree = ast.parse(content, filename=path)
    except SyntaxError as exc:
        units.append(
            {
                "unit_id": f"code:{path}:syntax_error",
                "name": "<SyntaxError>",
                "qualified_name": f"{path}:<SyntaxError>",
                "kind": "error",
                "source_file": path,
                "start_line": exc.lineno or 1,
                "end_line": exc.lineno or 1,
                "params": [],
                "return_annotation": "",
                "docstring": f"SyntaxError: {exc.msg}",
                "signature": f"SyntaxError on line {exc.lineno}: {exc.msg}",
                "returns": [],
                "raises": [],
                "is_public": False,
                "source_snippet": [],
            }
        )
        return units

    def make_snippet(start: int, end: int, max_lines: int = 45) -> List[Dict[str, Any]]:
        s = max(1, start)
        e = min(len(lines), end, s + max_lines - 1)
        return [{"line": i, "text": lines[i - 1]} for i in range(s, e + 1)]

    def build_func_unit(
        node: ast.FunctionDef | ast.AsyncFunctionDef,
        class_name: Optional[str] = None,
    ) -> Dict[str, Any]:
        params = extract_params(node.args)
        ret_ann = safe_unparse(node.returns)
        docstring = (ast.get_docstring(node) or "").strip()
        start_line = node.lineno
        end_line = getattr(node, "end_lineno", start_line)
        returns, raises = extract_behavior_cues(node)

        if class_name:
            kind = "method"
            qualified = f"{class_name}.{node.name}"
        elif isinstance(node, ast.AsyncFunctionDef):
            kind = "async_function"
            qualified = node.name
        else:
            kind = "function"
            qualified = node.name

        is_public = not node.name.startswith("_")
        # Include decorators start if present
        sig = format_code_signature(
            node.name,
            "async_function" if isinstance(node, ast.AsyncFunctionDef) else "function",
            params,
            ret_ann,
        )
        return {
            "unit_id": f"code:{path}:{qualified}:{start_line}",
            "name": node.name,
            "qualified_name": qualified,
            "kind": kind,
            "source_file": path,
            "start_line": start_line,
            "end_line": end_line,
            "params": params,
            "return_annotation": ret_ann,
            "docstring": docstring,
            "signature": sig,
            "returns": returns,
            "raises": raises,
            "is_async": isinstance(node, ast.AsyncFunctionDef),
            "is_public": is_public,
            "source_snippet": make_snippet(start_line, end_line),
        }

    for node in tree.body:
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            units.append(build_func_unit(node))
        elif isinstance(node, ast.ClassDef):
            start_line = node.lineno
            end_line = getattr(node, "end_lineno", start_line)
            bases = [safe_unparse(b) for b in node.bases]
            sig = f"class {node.name}({', '.join(bases)})" if bases else f"class {node.name}"
            units.append(
                {
                    "unit_id": f"code:{path}:{node.name}:{start_line}",
                    "name": node.name,
                    "qualified_name": node.name,
                    "kind": "class",
                    "source_file": path,
                    "start_line": start_line,
                    "end_line": end_line,
                    "params": [],
                    "return_annotation": "",
                    "docstring": (ast.get_docstring(node) or "").strip(),
                    "signature": sig,
                    "returns": [],
                    "raises": [],
                    "is_async": False,
                    "is_public": not node.name.startswith("_"),
                    "source_snippet": make_snippet(start_line, end_line, max_lines=30),
                }
            )
            for item in node.body:
                if isinstance(item, (ast.FunctionDef, ast.AsyncFunctionDef)):
                    units.append(build_func_unit(item, class_name=node.name))

    return units


# ---------------------------------------------------------------------------
# Module 2 — Markdown Documentation Parser
# ---------------------------------------------------------------------------


SIG_CALL_RE = re.compile(
    r"(?:(?:async\s+)?def\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*\(([^()]*)\)"
)
HEADING_RE = re.compile(r"^(#{1,6})\s+(.*)$")
BACKTICK_CALL_RE = re.compile(r"`((?:async\s+)?def\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*\(([^()`]*)\)`")
BACKTICK_CLASS_RE = re.compile(r"`class\s+([A-Za-z_][A-Za-z0-9_]*)`")
BACKTICK_IDENT_RE = re.compile(r"`([A-Za-z_][A-Za-z0-9_.]*)`")
PARAM_BULLET_RE = re.compile(
    r"^\s*[-*]\s+`?([A-Za-z_][A-Za-z0-9_]*)`?(?:\s*\(([^)]*)\))?\s*[:\-–—]\s*(.+)$"
)
DEFAULT_IN_PARENS_RE = re.compile(
    r"default(?:s?\s+to)?\s*[:=]?\s*`?([\"']?[^,)\]`]+[\"']?)`?",
    re.IGNORECASE,
)
DEFAULT_IN_TEXT_RE = re.compile(
    r"\b([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(`[^`]+`|\"[^\"]*\"|'[^']*'|[^\s,;)]+)"
)
RETURN_LINE_RE = re.compile(r"\breturns?\b|\breturn\s+type\b|\bproduces?\b", re.IGNORECASE)
RAISE_LINE_RE = re.compile(
    r"\b(?:raises?|throws?)\s+`?([A-Za-z_][A-Za-z0-9_]*(?:Error|Exception|Fault|Interrupt|Exit))`?",
    re.IGNORECASE,
)
NO_RAISE_RE = re.compile(
    r"\b(?:never|does\s+not|doesn't|won't|will\s+not)\s+(?:raise|throw)\b|\bsilently\s+(?:ignores?|returns?)\b",
    re.IGNORECASE,
)


def parse_param_list(param_str: str) -> Tuple[List[str], Dict[str, str]]:
    """Split a documented parameter string like `user_id: str, timeout: int = 30`."""
    raw = param_str.strip()
    if not raw:
        return [], {}

    # Split respecting brackets and quotes
    parts: List[str] = []
    buf: List[str] = []
    depth = 0
    quote: Optional[str] = None
    for ch in raw:
        if quote:
            buf.append(ch)
            if ch == quote:
                quote = None
            continue
        if ch in ("'", '"'):
            quote = ch
            buf.append(ch)
        elif ch in "([{":
            depth += 1
            buf.append(ch)
        elif ch in ")]}":
            depth = max(0, depth - 1)
            buf.append(ch)
        elif ch == "," and depth == 0:
            item = "".join(buf).strip()
            if item:
                parts.append(item)
            buf = []
        else:
            buf.append(ch)
    tail = "".join(buf).strip()
    if tail:
        parts.append(tail)

    names: List[str] = []
    defaults: Dict[str, str] = {}
    for p in parts:
        if p in ("self", "cls", "/", "*"):
            continue
        # Handle `name: type = default` or `name = default` or `name: type`
        default_val: Optional[str] = None
        lhs = p
        if "=" in p:
            lhs, rhs = p.split("=", 1)
            default_val = rhs.strip()
        if ":" in lhs:
            lhs = lhs.split(":", 1)[0]
        clean_name = lhs.strip().strip("`").strip()
        # Reject clearly invalid prose inside parens (e.g., "see below", "e.g. foo")
        if not re.match(r"^\*{0,2}[A-Za-z_][A-Za-z0-9_]*$", clean_name):
            continue
        names.append(clean_name)
        if default_val is not None and default_val != "":
            defaults[clean_name] = default_val.strip("`").strip()

    return names, defaults


def parse_return_claims(text: str) -> List[str]:
    """Extract coarse return expectations like 'none', 'bool', 'dict', 'list', 'str', 'int'."""
    lower = text.lower()
    claims: List[str] = []
    if re.search(r"\breturns?\s+`?(?:none|null)`?\b", lower):
        claims.append("none")
    if re.search(r"\breturns?\s+`?(?:true|false|bool|boolean)`?\b", lower):
        claims.append("bool")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:dict|dictionary|mapping|json|object)`?\b", lower):
        claims.append("dict")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:list|array|sequence)`?\b", lower):
        claims.append("list")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:str|string|text)`?\b", lower):
        claims.append("str")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:int|integer)`?\b", lower):
        claims.append("int")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:float)`?\b", lower):
        claims.append("float")
    if re.search(r"\breturns?\s+(?:a\s+|an\s+)?`?(?:tuple)`?\b", lower):
        claims.append("tuple")
    # Deduplicate preserving order
    return list(dict.fromkeys(claims))


def is_likely_api_symbol(symbol: str, from_signature: bool) -> bool:
    base = symbol.split(".")[-1].lower()
    if base in COMMON_BUILTINS_OR_NOISE:
        return False
    if len(base) < 3:
        return False
    if from_signature:
        # Must look like a snake_case or CamelCase code identifier
        if "_" in symbol or re.search(r"[a-z][A-Z]", symbol) or "." in symbol:
            return True
        # Plain single word signature only if not common English stopword
        return base not in STOP_WORDS and len(base) >= 4
    return "_" in symbol or bool(re.search(r"[a-z][A-Z]", symbol))


def parse_markdown_file(path: str, content: str, known_code_symbols: set[str]) -> List[Dict[str, Any]]:
    lines = content.splitlines()
    claims: List[Dict[str, Any]] = []
    current_heading = ""
    current_heading_level = 0
    in_code_block = False
    code_lang = ""
    active_claim: Optional[Dict[str, Any]] = None
    claim_counter = 0

    def next_id() -> str:
        nonlocal claim_counter
        claim_counter += 1
        return f"doc:{path}:{claim_counter}"

    def finalize_context(claim: Dict[str, Any], line_idx: int) -> None:
        s = max(1, claim["line_number"] - 1)
        e = min(len(lines), max(claim.get("end_line", claim["line_number"]), line_idx) + 1)
        claim["context_lines"] = [{"line": i, "text": lines[i - 1]} for i in range(s, e + 1)]

    def create_claim(
        line_no: int,
        symbol_name: str,
        raw_text: str,
        doc_params: List[str],
        doc_defaults: Dict[str, str],
        is_signature: bool,
        sig_line: str = "",
        explicit_return_type: str = "",
    ) -> Dict[str, Any]:
        c: Dict[str, Any] = {
            "claim_id": next_id(),
            "source_file": path,
            "line_number": line_no,
            "end_line": line_no,
            "sig_line_number": line_no,
            "sig_line_text": sig_line or raw_text,
            "symbol_name": symbol_name,
            "documented_params": list(doc_params),
            "documented_defaults": dict(doc_defaults),
            "documented_returns": parse_return_claims(raw_text),
            "documented_raises": [m.group(1) for m in RAISE_LINE_RE.finditer(raw_text)],
            "claims_no_raise": bool(NO_RAISE_RE.search(raw_text)),
            "claims_async": bool(re.search(r"\basync\s+def\b|\basynchronous\b|\bawaitable\b", raw_text, re.IGNORECASE)),
            "claims_sync": bool(re.search(r"\bsynchronous(?:ly)?\b", raw_text, re.IGNORECASE)),
            "explicit_return_type": explicit_return_type,
            "is_signature": is_signature,
            "raw_text": raw_text.strip(),
            "heading": current_heading,
            "param_lines": {},
            "default_lines": {k: line_no for k in doc_defaults},
            "behavior_lines": [],
            "context_lines": [],
        }
        if RETURN_LINE_RE.search(raw_text) or RAISE_LINE_RE.search(raw_text) or NO_RAISE_RE.search(raw_text):
            c["behavior_lines"].append({"line": line_no, "text": raw_text.strip()})
        return c

    def attach_line_to_claim(claim: Dict[str, Any], line_no: int, line_text: str) -> None:
        stripped = line_text.strip()
        if not stripped:
            return
        claim["end_line"] = max(claim["end_line"], line_no)
        # Keep raw_text concise for display, accumulate key lines
        if stripped not in claim["raw_text"] and len(claim["raw_text"]) < 800:
            claim["raw_text"] = f"{claim['raw_text']}\n{stripped}".strip()

        # Check param bullet: - `timeout` (int, default: 30): ...
        m_param = PARAM_BULLET_RE.match(line_text)
        if m_param:
            p_name = m_param.group(1)
            p_meta = m_param.group(2) or ""
            p_desc = m_param.group(3) or ""
            # Avoid turning section bullets like "- **Returns**: ..." into fake params
            if p_name.lower() not in ("returns", "return", "raises", "raise", "example", "note", "notes", "throws"):
                if p_name not in claim["documented_params"] and claim["is_signature"] is False:
                    pass
                claim["param_lines"][p_name] = {"line": line_no, "text": line_text}
                m_def = DEFAULT_IN_PARENS_RE.search(p_meta) or DEFAULT_IN_PARENS_RE.search(p_desc)
                if m_def:
                    val = m_def.group(1).strip().strip("`").strip()
                    claim["documented_defaults"][p_name] = val
                    claim["default_lines"][p_name] = line_no
                # Also look for `timeout=30` inside bullet
                for m_eq in DEFAULT_IN_TEXT_RE.finditer(line_text):
                    k, v = m_eq.group(1), m_eq.group(2).strip().strip("`")
                    if k == p_name or k in claim["documented_params"]:
                        claim["documented_defaults"][k] = v
                        claim["default_lines"][k] = line_no

        # Free-text `param=value` matches for already-known params or default statements
        for m_eq in DEFAULT_IN_TEXT_RE.finditer(stripped):
            k, v = m_eq.group(1), m_eq.group(2).strip().strip("`")
            if k in claim["documented_params"]:
                claim["documented_defaults"][k] = v
                claim["default_lines"][k] = line_no

        # Natural-language defaults mentioning a known param name
        # e.g., "Tokens expire after 30 minutes by default" or "defaults to 3 retries"
        if re.search(r"\bdefault", stripped, re.IGNORECASE):
            for p_name in claim["documented_params"]:
                p_tokens = split_identifier_tokens(p_name)
                line_lower = stripped.lower()
                if p_name.lower() in line_lower or any(tok in line_lower for tok in p_tokens if len(tok) >= 4):
                    m_val = re.search(
                        r"(?:default(?:s?\s+to)?\s*[:=]?\s*|by\s+default\s*[:=]?\s*)`?([\"']?[A-Za-z0-9_.\-]+[\"']?)`?",
                        stripped,
                        re.IGNORECASE,
                    )
                    if m_val:
                        candidate = m_val.group(1).strip("`").strip(".,;")
                        if candidate.lower() not in ("is", "the", "a", "an", "to", "for", "of"):
                            claim["documented_defaults"].setdefault(p_name, candidate)
                            claim["default_lines"].setdefault(p_name, line_no)

        # Return / Raise behavior cues
        ret_cues = parse_return_claims(stripped)
        if ret_cues:
            for r in ret_cues:
                if r not in claim["documented_returns"]:
                    claim["documented_returns"].append(r)
            claim["behavior_lines"].append({"line": line_no, "text": stripped})

        for m_raise in RAISE_LINE_RE.finditer(stripped):
            exc = m_raise.group(1)
            if exc not in claim["documented_raises"]:
                claim["documented_raises"].append(exc)
            claim["behavior_lines"].append({"line": line_no, "text": stripped})

        if NO_RAISE_RE.search(stripped):
            claim["claims_no_raise"] = True
            claim["behavior_lines"].append({"line": line_no, "text": stripped})

        if re.search(r"\bsynchronous(?:ly)?\b", stripped, re.IGNORECASE):
            claim["claims_sync"] = True
            claim["behavior_lines"].append({"line": line_no, "text": stripped})

    def symbol_already_claimed_at(sym: str, line_no: int) -> bool:
        norm = normalize_symbol(sym)
        return any(
            normalize_symbol(c["symbol_name"]) == norm and abs(c["line_number"] - line_no) <= 2
            for c in claims
        )

    for idx, line in enumerate(lines, start=1):
        stripped = line.strip()

        # Fenced code block toggle
        if stripped.startswith("```"):
            if not in_code_block:
                in_code_block = True
                code_lang = stripped[3:].strip().lower()
            else:
                in_code_block = False
                code_lang = ""
            continue

        # Inside fenced code block: look for `def func(...)` or `class Foo` in Python blocks
        if in_code_block:
            if code_lang in ("", "py", "python", "python3"):
                m_def = re.match(
                    r"^\s*(async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(([^)]*)\)(?:\s*->\s*([^:]+))?",
                    line,
                )
                if m_def:
                    sym = m_def.group(2)
                    doc_params, doc_defaults = parse_param_list(m_def.group(3))
                    ret_type = (m_def.group(4) or "").strip()
                    if active_claim and normalize_symbol(active_claim["symbol_name"]) == normalize_symbol(sym):
                        # Enrich existing heading claim with the exact code-block signature
                        active_claim["documented_params"] = doc_params
                        active_claim["documented_defaults"].update(doc_defaults)
                        for k in doc_defaults:
                            active_claim["default_lines"][k] = idx
                        active_claim["sig_line_number"] = idx
                        active_claim["sig_line_text"] = line
                        active_claim["is_signature"] = True
                        if ret_type:
                            active_claim["explicit_return_type"] = ret_type
                        if m_def.group(1):
                            active_claim["claims_async"] = True
                        active_claim["end_line"] = max(active_claim["end_line"], idx)
                    elif not symbol_already_claimed_at(sym, idx):
                        if active_claim:
                            finalize_context(active_claim, idx - 1)
                        new_c = create_claim(
                            line_no=idx,
                            symbol_name=sym,
                            raw_text=stripped,
                            doc_params=doc_params,
                            doc_defaults=doc_defaults,
                            is_signature=True,
                            sig_line=line,
                            explicit_return_type=ret_type,
                        )
                        if m_def.group(1):
                            new_c["claims_async"] = True
                        claims.append(new_c)
                        active_claim = new_c
                    continue

                m_cls = re.match(r"^\s*class\s+([A-Za-z_][A-Za-z0-9_]*)\b", line)
                if m_cls:
                    sym = m_cls.group(1)
                    if not symbol_already_claimed_at(sym, idx):
                        if active_claim:
                            finalize_context(active_claim, idx - 1)
                        new_c = create_claim(
                            line_no=idx,
                            symbol_name=sym,
                            raw_text=stripped,
                            doc_params=[],
                            doc_defaults={},
                            is_signature=False,
                            sig_line=line,
                        )
                        claims.append(new_c)
                        active_claim = new_c
            continue

        # Markdown headings
        m_head = HEADING_RE.match(line)
        if m_head:
            level = len(m_head.group(1))
            heading_text = m_head.group(2).strip()
            if active_claim:
                finalize_context(active_claim, idx - 1)
                active_claim = None
            current_heading = heading_text
            current_heading_level = level

            # Check if heading contains a function/method signature like ### `create_token(user_id, expiry=30)`
            m_bt_call = BACKTICK_CALL_RE.search(heading_text)
            if m_bt_call:
                sym = m_bt_call.group(2)
                doc_params, doc_defaults = parse_param_list(m_bt_call.group(3))
                new_c = create_claim(
                    line_no=idx,
                    symbol_name=sym,
                    raw_text=stripped,
                    doc_params=doc_params,
                    doc_defaults=doc_defaults,
                    is_signature=True,
                    sig_line=line,
                )
                claims.append(new_c)
                active_claim = new_c
                continue

            m_bt_cls = BACKTICK_CLASS_RE.search(heading_text)
            if m_bt_cls:
                sym = m_bt_cls.group(1)
                new_c = create_claim(
                    line_no=idx,
                    symbol_name=sym,
                    raw_text=stripped,
                    doc_params=[],
                    doc_defaults={},
                    is_signature=False,
                    sig_line=line,
                )
                claims.append(new_c)
                active_claim = new_c
                continue

            # Check if heading names a known code symbol or backticked identifier
            m_bt_id = BACKTICK_IDENT_RE.search(heading_text)
            if m_bt_id:
                sym = m_bt_id.group(1)
                if sym in known_code_symbols or normalize_symbol(sym) in {normalize_symbol(s) for s in known_code_symbols} or is_likely_api_symbol(sym, False):
                    new_c = create_claim(
                        line_no=idx,
                        symbol_name=sym,
                        raw_text=stripped,
                        doc_params=[],
                        doc_defaults={},
                        is_signature=False,
                        sig_line=line,
                    )
                    claims.append(new_c)
                    active_claim = new_c
                    continue

            # Plain heading matching a known symbol name
            for known in known_code_symbols:
                if re.search(rf"\b{re.escape(known)}\b", heading_text):
                    new_c = create_claim(
                        line_no=idx,
                        symbol_name=known,
                        raw_text=stripped,
                        doc_params=[],
                        doc_defaults={},
                        is_signature=False,
                        sig_line=line,
                    )
                    claims.append(new_c)
                    active_claim = new_c
                    break
            continue

        # Bullet / prose inline backtick signatures like `` `verify_token(token, secret)` ``
        m_inline_calls = list(BACKTICK_CALL_RE.finditer(line))
        if m_inline_calls:
            # Handle the first distinct call on this line as a claim if it's a real symbol
            for m_call in m_inline_calls:
                sym = m_call.group(2)
                params_raw = m_call.group(3)
                if not (sym in known_code_symbols or normalize_symbol(sym) in {normalize_symbol(s) for s in known_code_symbols} or is_likely_api_symbol(sym, True)):
                    continue
                doc_params, doc_defaults = parse_param_list(params_raw)
                # If this line is continuing an active claim for the same symbol, enrich it
                if active_claim and normalize_symbol(active_claim["symbol_name"]) == normalize_symbol(sym):
                    if doc_params and not active_claim["documented_params"]:
                        active_claim["documented_params"] = doc_params
                        active_claim["sig_line_number"] = idx
                        active_claim["sig_line_text"] = line
                        active_claim["is_signature"] = True
                    for k, v in doc_defaults.items():
                        active_claim["documented_defaults"].setdefault(k, v)
                        active_claim["default_lines"].setdefault(k, idx)
                    attach_line_to_claim(active_claim, idx, line)
                else:
                    if active_claim:
                        finalize_context(active_claim, idx - 1)
                    new_c = create_claim(
                        line_no=idx,
                        symbol_name=sym,
                        raw_text=stripped,
                        doc_params=doc_params,
                        doc_defaults=doc_defaults,
                        is_signature=True,
                        sig_line=line,
                    )
                    claims.append(new_c)
                    active_claim = new_c
                break
            continue

        # Check standalone backticked known code symbol starting a bullet (e.g., "- `AuthService`: ...")
        m_bullet_sym = re.match(r"^\s*[-*]\s+`([A-Za-z_][A-Za-z0-9_.]*)`\s*[:\-–—]", line)
        if m_bullet_sym:
            cand = m_bullet_sym.group(1)
            known_norms = {normalize_symbol(s): s for s in known_code_symbols}
            if cand in known_code_symbols or normalize_symbol(cand) in known_norms:
                if active_claim:
                    finalize_context(active_claim, idx - 1)
                new_c = create_claim(
                    line_no=idx,
                    symbol_name=cand,
                    raw_text=stripped,
                    doc_params=[],
                    doc_defaults={},
                    is_signature=False,
                    sig_line=line,
                )
                claims.append(new_c)
                active_claim = new_c
                continue

        # Otherwise attach description / parameter / return / raise details to active claim
        if active_claim:
            attach_line_to_claim(active_claim, idx, line)

    if active_claim:
        finalize_context(active_claim, len(lines))

    # Ensure every claim has context_lines populated
    for c in claims:
        if not c["context_lines"]:
            s = max(1, c["line_number"] - 1)
            e = min(len(lines), c["end_line"] + 1)
            c["context_lines"] = [{"line": i, "text": lines[i - 1]} for i in range(s, e + 1)]

    return claims


# ---------------------------------------------------------------------------
# Module 3 — Bidirectional Traceability Linker
# ---------------------------------------------------------------------------


def compute_link_score(unit: Dict[str, Any], claim: Dict[str, Any]) -> Tuple[str, float]:
    c_sym = claim["symbol_name"].strip()
    c_short = c_sym.split(".")[-1]
    u_name = unit["name"]
    u_qual = unit["qualified_name"]

    if c_sym == u_qual:
        return "exact_qualified", 0.99
    if c_sym == u_name or c_short == u_name:
        return "exact_symbol", 0.96

    c_norm = normalize_symbol(c_sym)
    u_norm = normalize_symbol(u_name)
    if c_norm and u_norm and c_norm == u_norm:
        return "normalized_match", 0.90

    # Fuzzy + token overlap fallback
    if len(c_norm) >= 4 and len(u_norm) >= 4:
        seq_ratio = difflib.SequenceMatcher(None, c_norm, u_norm).ratio()
        u_tokens = set(split_identifier_tokens(u_name))
        c_tokens = set(split_identifier_tokens(c_sym))
        jaccard = (len(u_tokens & c_tokens) / len(u_tokens | c_tokens)) if (u_tokens and c_tokens) else 0.0
        combined = max(seq_ratio, 0.55 * seq_ratio + 0.45 * jaccard)
        if combined >= 0.72:
            return "fuzzy_overlap", round(min(0.84, combined), 2)

    return "", 0.0


def build_trace_links(
    code_units: List[Dict[str, Any]],
    doc_claims: List[Dict[str, Any]],
) -> Tuple[List[Dict[str, Any]], set[str], set[str]]:
    links: List[Dict[str, Any]] = []
    linked_unit_ids: set[str] = set()
    linked_claim_ids: set[str] = set()
    link_counter = 0

    real_units = [u for u in code_units if u["kind"] != "error"]

    for claim in doc_claims:
        best_unit: Optional[Dict[str, Any]] = None
        best_match_type = ""
        best_score = 0.0

        for unit in real_units:
            m_type, score = compute_link_score(unit, claim)
            # Slight preference for exact name match over fuzzy, and functions over classes when signatures match
            bonus = 0.01 if (claim.get("is_signature") and unit["kind"] in ("function", "async_function", "method")) else 0.0
            if score + bonus > best_score:
                best_score = score + bonus
                best_match_type = m_type
                best_unit = unit

        if best_unit is not None and best_score >= 0.72:
            link_counter += 1
            conf = round(min(0.99, best_score), 2)
            link_id = f"link:{link_counter}"
            links.append(
                {
                    "link_id": link_id,
                    "unit_id": best_unit["unit_id"],
                    "claim_id": claim["claim_id"],
                    "code_symbol": best_unit["qualified_name"],
                    "code_file": best_unit["source_file"],
                    "code_lines": [best_unit["start_line"], best_unit["end_line"]],
                    "doc_file": claim["source_file"],
                    "doc_line": claim["line_number"],
                    "doc_heading": claim["heading"],
                    "doc_text": claim["raw_text"].splitlines()[0][:180] if claim["raw_text"] else "",
                    "match_type": best_match_type,
                    "confidence": conf,
                    "status": "synced",
                }
            )
            linked_unit_ids.add(best_unit["unit_id"])
            linked_claim_ids.add(claim["claim_id"])

    return links, linked_unit_ids, linked_claim_ids


# ---------------------------------------------------------------------------
# Modules 4A & 4B — Hybrid Structural + Semantic Drift Detection
# ---------------------------------------------------------------------------


def make_drift_report(
    report_idx: int,
    link_id: str,
    unit_id: str,
    source_file: str,
    drift_type: str,
    verdict: str,
    confidence: float,
    cited_lines: List[int],
    reason: str,
    suggested_diff: str,
) -> Dict[str, Any]:
    return {
        "report_id": f"drift-{report_idx:03d}",
        "link_id": link_id,
        "unit_id": unit_id,
        "source_file": source_file,
        "drift_type": drift_type,
        "verdict": verdict,
        "confidence": round(max(0.0, min(1.0, confidence)), 2),
        "cited_lines": sorted(set(int(x) for x in cited_lines if x and x > 0)),
        "reason": reason,
        "suggested_diff": suggested_diff,
        "status": "pending",
        "edited_diff": "",
    }


def replace_signature_in_line(line: str, func_name: str, new_params_str: str) -> str:
    pattern = re.compile(rf"(\b{re.escape(func_name)}\s*\()[^()]*(\))")
    if pattern.search(line):
        return pattern.sub(rf"\1{new_params_str}\2", line, count=1)
    return line


def format_params_for_doc(params: List[Dict[str, Any]]) -> str:
    parts: List[str] = []
    for p in params:
        if p["name"] in ("self", "cls"):
            continue
        s = p["name"]
        if p.get("default") is not None:
            s += f"={p['default']}"
        parts.append(s)
    return ", ".join(parts)


def detect_drifts(
    code_units: List[Dict[str, Any]],
    doc_claims: List[Dict[str, Any]],
    trace_links: List[Dict[str, Any]],
    linked_unit_ids: set[str],
    linked_claim_ids: set[str],
    doc_files_map: Dict[str, List[str]],
) -> List[Dict[str, Any]]:
    reports: List[Dict[str, Any]] = []
    unit_by_id = {u["unit_id"]: u for u in code_units}
    claim_by_id = {c["claim_id"]: c for c in doc_claims}
    link_drift_set: set[str] = set()

    def add_report(**kwargs: Any) -> None:
        reports.append(make_drift_report(len(reports) + 1, **kwargs))

    # --- Checks on Linked Code ↔ Doc Pairs ---
    for link in trace_links:
        unit = unit_by_id.get(link["unit_id"])
        claim = claim_by_id.get(link["claim_id"])
        if not unit or not claim:
            continue

        code_params = [p for p in unit.get("params", []) if p["name"] not in ("self", "cls")]
        code_param_names = [p["name"] for p in code_params]
        code_param_map = {p["name"]: p for p in code_params}
        doc_params = list(claim.get("documented_params", []))
        doc_defaults = dict(claim.get("documented_defaults", {}))
        doc_file = claim["source_file"]
        sig_line_no = claim.get("sig_line_number", claim["line_number"])
        sig_line_text = claim.get("sig_line_text", "")
        code_sig_params_str = format_params_for_doc(code_params)

        # ---- 4A.1: Structural — Signature / Parameter Mismatch ----
        if claim.get("is_signature") and unit["kind"] in ("function", "async_function", "method"):
            added = [p for p in code_param_names if p not in doc_params]
            removed = [p for p in doc_params if p not in code_param_names]

            if added or removed:
                # Detect likely renames
                renames: List[str] = []
                remaining_added = list(added)
                remaining_removed = list(removed)
                for r_name in list(removed):
                    best_match = None
                    best_ratio = 0.0
                    for a_name in remaining_added:
                        ratio = difflib.SequenceMatcher(None, r_name.lower(), a_name.lower()).ratio()
                        # Check same position boost
                        same_pos = (
                            r_name in doc_params
                            and a_name in code_param_names
                            and doc_params.index(r_name) == code_param_names.index(a_name)
                        )
                        score = ratio + (0.2 if same_pos else 0.0)
                        if score >= 0.55 and score > best_ratio:
                            best_ratio = score
                            best_match = a_name
                    if best_match:
                        renames.append(f"`{r_name}` → `{best_match}`")
                        remaining_added.remove(best_match)
                        remaining_removed.remove(r_name)

                details: List[str] = []
                if renames:
                    details.append(f"renamed parameter(s): {', '.join(renames)}")
                if remaining_added:
                    details.append(f"missing from docs (added in code): {', '.join(f'`{p}`' for p in remaining_added)}")
                if remaining_removed:
                    details.append(f"removed from code (stale in docs): {', '.join(f'`{p}`' for p in remaining_removed)}")

                verdict = "Parameter Renamed" if (renames and not remaining_added and not remaining_removed) else "Signature Parameter Mismatch"
                reason = (
                    f"Documented signature for `{claim['symbol_name']}` in `{doc_file}` (line {sig_line_no}) "
                    f"diverges from `{unit['source_file']}` (lines {unit['start_line']}-{unit['end_line']}): "
                    f"{'; '.join(details)}. Actual signature is `{unit['signature']}`."
                )
                updated_line = replace_signature_in_line(sig_line_text, claim["symbol_name"].split(".")[-1], code_sig_params_str)
                if updated_line == sig_line_text:
                    updated_line = f"`{unit['signature']}`"
                diff = build_unified_diff(doc_file, sig_line_no, sig_line_text, updated_line)

                add_report(
                    link_id=link["link_id"],
                    unit_id=unit["unit_id"],
                    source_file=doc_file,
                    drift_type="structural",
                    verdict=verdict,
                    confidence=0.96,
                    cited_lines=[sig_line_no, unit["start_line"], unit["end_line"]],
                    reason=reason,
                    suggested_diff=diff,
                )
                link_drift_set.add(link["link_id"])

        # ---- 4B.1: Semantic — Default Value Mismatch ----
        for param_name, doc_val in doc_defaults.items():
            code_p = code_param_map.get(param_name)
            if not code_p or code_p.get("default") is None:
                continue
            code_val = str(code_p["default"])
            if normalize_value(doc_val) != normalize_value(code_val):
                def_line_no = claim.get("default_lines", {}).get(param_name, sig_line_no)
                doc_lines = doc_files_map.get(doc_file, [])
                old_line = doc_lines[def_line_no - 1] if 0 < def_line_no <= len(doc_lines) else sig_line_text
                # Replace the stale default value in that line cleanly
                new_line = re.sub(
                    rf"({re.escape(param_name)}\s*=\s*){re.escape(doc_val)}",
                    rf"\g<1>{code_val}",
                    old_line,
                )
                if new_line == old_line:
                    new_line = re.sub(
                        rf"\b{re.escape(doc_val)}\b",
                        code_val,
                        old_line,
                        count=1,
                    )
                if new_line == old_line:
                    new_line = f"{old_line} (actual default: {param_name}={code_val})"

                reason = (
                    f"Default value mismatch for parameter `{param_name}` of `{unit['qualified_name']}`: "
                    f"`{doc_file}` (line {def_line_no}) documents `{param_name}={doc_val}`, whereas "
                    f"the Python AST in `{unit['source_file']}` (line {unit['start_line']}) sets "
                    f"`{param_name}={code_val}`."
                )
                diff = build_unified_diff(doc_file, def_line_no, old_line, new_line)

                add_report(
                    link_id=link["link_id"],
                    unit_id=unit["unit_id"],
                    source_file=doc_file,
                    drift_type="semantic",
                    verdict=f"Default Value Drift ({param_name})",
                    confidence=0.95,
                    cited_lines=[def_line_no, unit["start_line"]],
                    reason=reason,
                    suggested_diff=diff,
                )
                link_drift_set.add(link["link_id"])

        # ---- 4B.2: Semantic — Return / Exception Contradiction ----
        code_raises = [r["exception"] for r in unit.get("raises", []) if r.get("exception")]
        code_raise_lines = [r["line"] for r in unit.get("raises", []) if r.get("line")]
        code_returns_none = any(r.get("type_cue") == "none" for r in unit.get("returns", []))
        code_returns_false = any(r.get("expression") == "False" for r in unit.get("returns", []))
        code_ret_cues = {r.get("type_cue") for r in unit.get("returns", []) if r.get("type_cue") in TYPE_ALIAS_MAP.values()}
        code_ret_ann = (unit.get("return_annotation") or "").strip()
        code_ret_ann_base = TYPE_ALIAS_MAP.get(code_ret_ann.lower().split("[")[0].strip(), "")

        doc_returns = claim.get("documented_returns", [])
        doc_raises = claim.get("documented_raises", [])
        behavior_lines = claim.get("behavior_lines", [])

        # (a) Docs claim returns None/False (or never raises), while code raises an exception
        contradiction_reported = False
        if code_raises and (
            ("none" in doc_returns and not code_returns_none)
            or ("bool" in doc_returns and not code_returns_false and re.search(r"returns?\s+`?false`?", claim["raw_text"], re.IGNORECASE))
            or claim.get("claims_no_raise")
        ):
            unique_excs = list(dict.fromkeys(code_raises))
            exc_summary = ", ".join(f"`{e}`" for e in unique_excs)
            # Pick the most specific doc behavior line
            target_line_no = claim["line_number"]
            target_line_text = claim["raw_text"].splitlines()[0]
            for bl in behavior_lines:
                if re.search(r"returns?\s+`?(?:none|null|false)`?|never\s+raise|does\s+not\s+raise|silently", bl["text"], re.IGNORECASE):
                    target_line_no = bl["line"]
                    target_line_text = bl["text"]
                    break
            new_text = re.sub(
                r"\b(?:returns?\s+`?(?:none|null|false)`?|never\s+(?:raises?|throws?)|does\s+not\s+(?:raise|throw))[^.]*",
                f"raises {', '.join(f'`{e}`' for e in unique_excs)}",
                target_line_text,
                flags=re.IGNORECASE,
            )
            if new_text == target_line_text:
                new_text = f"Raises {exc_summary} on failure."

            cited = [target_line_no] + code_raise_lines[:2]
            reason = (
                f"Behavior contradiction for `{unit['qualified_name']}`: `{doc_file}` (line {target_line_no}) "
                f"states \"{target_line_text.strip()[:140]}\", but `{unit['source_file']}` "
                f"(line(s) {', '.join(str(x) for x in code_raise_lines[:3])}) actually raises {exc_summary} "
                f"instead of returning `None`/`False`."
            )
            diff = build_unified_diff(doc_file, target_line_no, target_line_text, new_text)

            add_report(
                link_id=link["link_id"],
                unit_id=unit["unit_id"],
                source_file=doc_file,
                drift_type="semantic",
                verdict="Return vs Exception Contradiction",
                confidence=0.91,
                cited_lines=cited,
                reason=reason,
                suggested_diff=diff,
            )
            link_drift_set.add(link["link_id"])
            contradiction_reported = True

        # (b) Docs claim a specific exception that the code never raises
        if not contradiction_reported and doc_raises:
            code_raise_norms = {e.split(".")[-1].lower() for e in code_raises}
            missing_excs = [e for e in doc_raises if e.lower() not in code_raise_norms]
            if missing_excs and not code_raises:
                target_line_no = claim["line_number"]
                target_line_text = claim["raw_text"].splitlines()[0]
                for bl in behavior_lines:
                    if any(e in bl["text"] for e in missing_excs):
                        target_line_no = bl["line"]
                        target_line_text = bl["text"]
                        break
                actual_ret = code_ret_ann or (", ".join(sorted(code_ret_cues)) if code_ret_cues else "a value")
                new_text = re.sub(
                    r"\b(?:raises?|throws?)\s+`?[A-Za-z_][A-Za-z0-9_]*`?",
                    f"returns `{actual_ret}` (no exception raised)",
                    target_line_text,
                    count=1,
                    flags=re.IGNORECASE,
                )
                reason = (
                    f"Exception behavior mismatch for `{unit['qualified_name']}`: `{doc_file}` (line {target_line_no}) "
                    f"documents raising {', '.join(f'`{e}`' for e in missing_excs)}, but `{unit['source_file']}` "
                    f"(lines {unit['start_line']}-{unit['end_line']}) contains no `raise` statement."
                )
                diff = build_unified_diff(doc_file, target_line_no, target_line_text, new_text)
                add_report(
                    link_id=link["link_id"],
                    unit_id=unit["unit_id"],
                    source_file=doc_file,
                    drift_type="semantic",
                    verdict="Documented Exception Not Raised",
                    confidence=0.86,
                    cited_lines=[target_line_no, unit["start_line"], unit["end_line"]],
                    reason=reason,
                    suggested_diff=diff,
                )
                link_drift_set.add(link["link_id"])

        # (c) Return type contradiction (e.g., docs claim returns `str`, AST annotation is `-> dict`)
        if not contradiction_reported and code_ret_ann_base and doc_returns:
            if (
                code_ret_ann_base not in doc_returns
                and not ("none" in doc_returns and "optional" in code_ret_ann.lower())
                and not ("none" in doc_returns and "none" in code_ret_ann.lower())
                and not any(r in code_ret_cues for r in doc_returns)
            ):
                target_line_no = claim["line_number"]
                target_line_text = claim["raw_text"].splitlines()[0]
                for bl in behavior_lines:
                    if RETURN_LINE_RE.search(bl["text"]):
                        target_line_no = bl["line"]
                        target_line_text = bl["text"]
                        break
                new_text = re.sub(
                    rf"\b{re.escape(doc_returns[0])}\b",
                    code_ret_ann,
                    target_line_text,
                    count=1,
                    flags=re.IGNORECASE,
                )
                if new_text == target_line_text:
                    new_text = f"Returns `{code_ret_ann}`."
                reason = (
                    f"Return type contradiction for `{unit['qualified_name']}`: `{doc_file}` (line {target_line_no}) "
                    f"describes returning `{', '.join(doc_returns)}`, while `{unit['source_file']}` (line {unit['start_line']}) "
                    f"is annotated `-> {code_ret_ann}`."
                )
                diff = build_unified_diff(doc_file, target_line_no, target_line_text, new_text)
                add_report(
                    link_id=link["link_id"],
                    unit_id=unit["unit_id"],
                    source_file=doc_file,
                    drift_type="semantic",
                    verdict="Return Type Contradiction",
                    confidence=0.88,
                    cited_lines=[target_line_no, unit["start_line"]],
                    reason=reason,
                    suggested_diff=diff,
                )
                link_drift_set.add(link["link_id"])

        # (d) Sync vs Async contradiction
        if unit.get("is_async") and claim.get("claims_sync"):
            target_line_no = claim["line_number"]
            target_line_text = claim["raw_text"].splitlines()[0]
            for bl in behavior_lines:
                if re.search(r"synchronous", bl["text"], re.IGNORECASE):
                    target_line_no = bl["line"]
                    target_line_text = bl["text"]
                    break
            new_text = re.sub(r"\bsynchronous(ly)?\b", "asynchronously", target_line_text, flags=re.IGNORECASE)
            add_report(
                link_id=link["link_id"],
                unit_id=unit["unit_id"],
                source_file=doc_file,
                drift_type="semantic",
                verdict="Sync vs Async Mismatch",
                confidence=0.87,
                cited_lines=[target_line_no, unit["start_line"]],
                reason=(
                    f"`{doc_file}` (line {target_line_no}) describes `{unit['qualified_name']}` as synchronous, "
                    f"but `{unit['source_file']}` (line {unit['start_line']}) defines it as `async def`."
                ),
                suggested_diff=build_unified_diff(doc_file, target_line_no, target_line_text, new_text),
            )
            link_drift_set.add(link["link_id"])

    # Update link status to drifted/synced
    for link in trace_links:
        if link["link_id"] in link_drift_set:
            link["status"] = "drifted"

    # --- 4A.2: Structural — Ghost / Removed Symbols in Documentation ---
    for claim in doc_claims:
        if claim["claim_id"] in linked_claim_ids:
            continue
        if not claim.get("is_signature") and not is_likely_api_symbol(claim["symbol_name"], False):
            continue
        if claim["symbol_name"].split(".")[-1].lower() in COMMON_BUILTINS_OR_NOISE:
            continue
        doc_file = claim["source_file"]
        line_no = claim["line_number"]
        old_line = claim.get("sig_line_text") or claim["raw_text"].splitlines()[0]
        new_line = f"<!-- Removed: `{claim['symbol_name']}` was not found in the current Python codebase -->"
        reason = (
            f"Ghost/removed symbol: `{doc_file}` (line {line_no}) documents `{claim['symbol_name']}`, "
            f"which does not exist anywhere in the analyzed Python source files. "
            f"It may have been removed or renamed."
        )
        add_report(
            link_id="",
            unit_id="",
            source_file=doc_file,
            drift_type="structural",
            verdict=f"Ghost Symbol: {claim['symbol_name']}",
            confidence=0.89,
            cited_lines=[line_no],
            reason=reason,
            suggested_diff=build_unified_diff(doc_file, line_no, old_line, new_line),
        )

    # --- 4A.3: Structural — Undocumented Public Python Code ---
    default_doc_file = next(iter(doc_files_map.keys()), "README.md")
    doc_line_count = len(doc_files_map.get(default_doc_file, []))
    for unit in code_units:
        if unit["kind"] not in ("function", "async_function", "class"):
            continue
        if not unit.get("is_public"):
            continue
        if unit["unit_id"] in linked_unit_ids:
            continue
        doc_line_hint = max(1, doc_line_count)
        old_line = f"## End of {default_doc_file}"
        if doc_line_count > 0:
            old_line = doc_files_map[default_doc_file][doc_line_count - 1]
        new_block = (
            f"{old_line}\n\n"
            f"### `{unit['signature']}`\n"
            f"{unit['docstring'].splitlines()[0] if unit.get('docstring') else 'TODO: Add documentation for this public API.'}"
        )
        reason = (
            f"Undocumented public {unit['kind'].replace('_', ' ')}: `{unit['qualified_name']}` "
            f"in `{unit['source_file']}` (lines {unit['start_line']}-{unit['end_line']}) has no matching "
            f"documentation section in the repository's Markdown files."
        )
        add_report(
            link_id="",
            unit_id=unit["unit_id"],
            source_file=unit["source_file"],
            drift_type="structural",
            verdict=f"Undocumented Public {unit['kind'].replace('_', ' ').title()}",
            confidence=0.82,
            cited_lines=[unit["start_line"], unit["end_line"]],
            reason=reason,
            suggested_diff=build_unified_diff(default_doc_file, doc_line_hint, old_line, new_block),
        )

    return reports


# ---------------------------------------------------------------------------
# Routes
# ---------------------------------------------------------------------------


@app.get("/health")
def health_check() -> Dict[str, Any]:
    return {
        "status": "ok",
        "service": "codecompass-python-engine",
        "mode": "local_hybrid_ast_semantic",
        "llm_required": False,
    }


@app.post("/analyze")
def analyze_repo(req: AnalyzeRequest) -> Dict[str, Any]:
    updated_hashes: Dict[str, str] = {}
    skipped_files: List[str] = []
    changed_files: List[str] = []
    file_statuses: List[Dict[str, Any]] = []

    for f in req.files:
        h = sha256_text(f.content)
        updated_hashes[f.path] = h
        prev = req.previous_hashes.get(f.path)
        if prev is not None and prev == h:
            skipped_files.append(f.path)
            status = "skipped"
        else:
            changed_files.append(f.path)
            status = "analyzed"

        kind = "python" if f.path.lower().endswith(".py") else ("markdown" if f.path.lower().endswith(".md") else "other")
        file_statuses.append(
            {
                "path": f.path,
                "sha256": h,
                "short_hash": h[:12],
                "status": status,
                "line_count": len(f.content.splitlines()),
                "kind": kind,
            }
        )

    # Check if files were removed compared to previous_hashes
    removed_files = [p for p in req.previous_hashes.keys() if p not in updated_hashes]
    all_unchanged = (
        len(req.files) > 0
        and len(changed_files) == 0
        and len(removed_files) == 0
        and len(skipped_files) == len(req.files)
    )

    if all_unchanged:
        return {
            "repo_id": req.repo_id,
            "all_unchanged": True,
            "skipped_files": skipped_files,
            "updated_hashes": updated_hashes,
            "file_statuses": file_statuses,
            "code_units": [],
            "doc_claims": [],
            "trace_links": [],
            "drift_reports": [],
            "summary": {
                "total_files": len(req.files),
                "analyzed_files": 0,
                "skipped_files_count": len(skipped_files),
                "skipped_files": skipped_files,
                "all_unchanged": True,
                "analysis_mode": "local_hybrid_ast_semantic",
                "llm_enabled": req.enable_llm,
                "files": file_statuses,
            },
        }

    # Analyze full provided codebase context so cross-file links stay accurate
    code_units: List[Dict[str, Any]] = []
    py_files = [f for f in req.files if f.path.lower().endswith(".py")]
    md_files = [f for f in req.files if f.path.lower().endswith(".md")]
    doc_files_map: Dict[str, List[str]] = {f.path: f.content.splitlines() for f in md_files}

    for pf in py_files:
        code_units.extend(parse_python_file(pf.path, pf.content))

    known_symbols = {
        u["name"] for u in code_units if u["kind"] != "error"
    } | {
        u["qualified_name"] for u in code_units if u["kind"] != "error"
    }

    doc_claims: List[Dict[str, Any]] = []
    for mf in md_files:
        doc_claims.extend(parse_markdown_file(mf.path, mf.content, known_symbols))

    trace_links, linked_unit_ids, linked_claim_ids = build_trace_links(code_units, doc_claims)

    drift_reports = detect_drifts(
        code_units=code_units,
        doc_claims=doc_claims,
        trace_links=trace_links,
        linked_unit_ids=linked_unit_ids,
        linked_claim_ids=linked_claim_ids,
        doc_files_map=doc_files_map,
    )

    structural_drifts = sum(1 for d in drift_reports if d["drift_type"] == "structural")
    semantic_drifts = sum(1 for d in drift_reports if d["drift_type"] == "semantic")
    synced_links = sum(1 for l in trace_links if l["status"] == "synced")
    drifted_links = sum(1 for l in trace_links if l["status"] == "drifted")
    undocumented_units = sum(
        1
        for u in code_units
        if u["kind"] in ("function", "async_function", "class")
        and u.get("is_public")
        and u["unit_id"] not in linked_unit_ids
    )

    # Health score (0–100 integer)
    # Penalize structural/semantic drifts proportionally against total surface area
    total_surface = max(1, len(trace_links) + undocumented_units)
    penalty = structural_drifts * 12 + semantic_drifts * 15
    if len(drift_reports) == 0:
        health_score = 100
    else:
        raw_score = 100 - int(round(min(92, (penalty / max(1.0, total_surface * 0.45)) * 18)))
        health_score = max(8, min(99, raw_score))

    summary = {
        "total_files": len(req.files),
        "analyzed_files": len(changed_files),
        "skipped_files_count": len(skipped_files),
        "skipped_files": skipped_files,
        "all_unchanged": False,
        "total_code_units": len([u for u in code_units if u["kind"] != "error"]),
        "total_doc_claims": len(doc_claims),
        "total_trace_links": len(trace_links),
        "synced_links": synced_links,
        "drifted_links": drifted_links,
        "undocumented_units": undocumented_units,
        "total_drifts": len(drift_reports),
        "structural_drifts": structural_drifts,
        "semantic_drifts": semantic_drifts,
        "health_score": health_score,
        "analysis_mode": "local_hybrid_ast_semantic",
        "llm_enabled": req.enable_llm,
        "files": file_statuses,
    }

    return {
        "repo_id": req.repo_id,
        "all_unchanged": False,
        "skipped_files": skipped_files,
        "updated_hashes": updated_hashes,
        "file_statuses": file_statuses,
        "code_units": code_units,
        "doc_claims": doc_claims,
        "trace_links": trace_links,
        "drift_reports": drift_reports,
        "summary": summary,
    }
