#!/usr/bin/env python3
"""
AgentLimb HTTP RPC Client (agentlimb_client.py)
Directly calls http://127.0.0.1:8765/api/tool with dynamic port discovery and multi-profile routing.

Features:
  - Dynamic discovery of bridge port (8765-8780)
  - Universal call_tool(tool, arguments, timeout)
  - Profile-aware routing via "browser" argument
  - Convenience wrappers: eval_js(), get_tabs(), get_status()
"""

import json
import os
import urllib.request
import urllib.error
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

DEFAULT_PORTS: Tuple[int, ...] = tuple(range(8765, 8781))
_TOKEN_CACHE: Dict[int, str] = {}


def _agentlimb_home() -> Path:
    return Path(os.environ.get("HOME") or os.environ.get("USERPROFILE") or str(Path.home())) / ".agentlimb"


def _read_bridge_token(port: int, force_refresh: bool = False) -> Optional[str]:
    env_token = os.environ.get("AGENTLIMB_RPC_TOKEN")
    if env_token:
        return env_token.strip()
    if not force_refresh and port in _TOKEN_CACHE:
        return _TOKEN_CACHE[port]
    token_path = _agentlimb_home() / f"bridge-{port}.token"
    try:
        token = token_path.read_text(encoding="utf-8").strip()
        if token:
            _TOKEN_CACHE[port] = token
            return token
    except OSError:
        pass
    _TOKEN_CACHE.pop(port, None)
    return None


def _parse_port_from_url(url: str) -> Optional[int]:
    try:
        host_port = url.split("://", 1)[1].split("/", 1)[0]
        return int(host_port.rsplit(":", 1)[1])
    except Exception:
        return None


def get_bridge_url(host: str = "127.0.0.1", ports: Tuple[int, ...] = DEFAULT_PORTS) -> str:
    """Probe the health endpoints of candidate bridge ports and return the active /api/tool URL."""
    for port in ports:
        try:
            req = urllib.request.Request(f"http://{host}:{port}/health")
            with urllib.request.urlopen(req, timeout=1.0) as resp:
                if resp.status == 200:
                    return f"http://{host}:{port}/api/tool"
        except Exception:
            continue
    return f"http://{host}:{ports[0]}/api/tool"


def get_status(host: str = "127.0.0.1", ports: Tuple[int, ...] = DEFAULT_PORTS) -> Optional[Dict[str, Any]]:
    """Return the health and connected browser info from the active bridge."""
    for port in ports:
        try:
            req = urllib.request.Request(f"http://{host}:{port}/health")
            with urllib.request.urlopen(req, timeout=1.0) as resp:
                if resp.status == 200:
                    return json.loads(resp.read().decode("utf-8"))
        except Exception:
            continue
    return None


def call_tool(
    tool: str,
    arguments: Optional[Dict[str, Any]] = None,
    timeout: float = 60.0,
    host: str = "127.0.0.1",
    ports: Tuple[int, ...] = DEFAULT_PORTS,
) -> Any:
    """Invoke an AgentLimb browser tool over HTTP POST /api/tool."""
    payload = {
        "tool": tool,
        "arguments": arguments or {},
        "timeoutMs": int(timeout * 1000),
    }
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    url = get_bridge_url(host=host, ports=ports)
    port = _parse_port_from_url(url)

    def _send(token: Optional[str]) -> Any:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        req = urllib.request.Request(url, data=data, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=timeout + 5) as resp:
            res = json.loads(resp.read().decode("utf-8"))
            if not res.get("ok"):
                raise RuntimeError(f"AgentLimb tool execution failed: {res.get('error')}")
            return res.get("result")

    token = _read_bridge_token(port) if port is not None else None
    try:
        return _send(token)
    except urllib.error.HTTPError as err:
        # Bridge may have restarted on the same port with a fresh token; retry once.
        if err.code == 401 and port is not None and not os.environ.get("AGENTLIMB_RPC_TOKEN"):
            refreshed = _read_bridge_token(port, force_refresh=True)
            if refreshed and refreshed != token:
                try:
                    return _send(refreshed)
                except urllib.error.HTTPError as retry_err:
                    body = retry_err.read().decode("utf-8") if retry_err.fp else ""
                    raise RuntimeError(f"HTTP {retry_err.code}: {body}") from retry_err
        body = err.read().decode("utf-8") if err.fp else ""
        raise RuntimeError(f"HTTP {err.code}: {body}") from err


def eval_js(
    expression: str,
    browser: Optional[str] = None,
    tab_id: Optional[int] = None,
    timeout: float = 60.0,
) -> Any:
    """Evaluate JavaScript in a tab (optionally targeting a specific browser profile/tab)."""
    args: Dict[str, Any] = {"expression": expression}
    if browser:
        args["browser"] = browser
    if tab_id is not None:
        args["tabId"] = int(tab_id)
    return call_tool("javascript_eval", args, timeout=timeout)


def get_tabs(browser: Optional[str] = None) -> List[Dict[str, Any]]:
    """List open tabs (optionally for a specific browser profile)."""
    args: Dict[str, Any] = {}
    if browser:
        args["browser"] = browser
    res = call_tool("tabs_context", args)
    if isinstance(res, dict) and "result" in res:
        res = res["result"]
    if isinstance(res, dict) and "tabs" in res:
        return res["tabs"]
    return []


def upload_file(
    files: List[str],
    browser: Optional[str] = None,
    tab_id: Optional[int] = None,
    selector: Optional[str] = None,
    ref: Optional[int] = None,
    timeout: float = 60.0,
) -> Any:
    """Upload one or more local files to an <input type=\"file\"> via CDP DOM.setFileInputFiles."""
    args: Dict[str, Any] = {"files": list(files)}
    if browser:
        args["browser"] = browser
    if tab_id is not None:
        args["tabId"] = int(tab_id)
    if selector:
        args["selector"] = selector
    if ref is not None:
        args["ref"] = int(ref)
    return call_tool("upload_file", args, timeout=timeout)


if __name__ == "__main__":
    print("Testing AgentLimb RPC Client...")
    status = get_status()
    if not status:
        print("❌ No running AgentLimb bridge server found on ports 8765-8780.")
    else:
        print(f"✅ Bridge found on port {status.get('port')}: version {status.get('version')}")
        browsers = status.get("browserList", [])
        print(f"Connected browsers: {len(browsers)}")
        for b in browsers:
            print(f"  - {b.get('label')} (id: {b.get('id')}, active: {b.get('active')})")
        tabs = get_tabs()
        print(f"Active browser open tabs: {len(tabs)}")
