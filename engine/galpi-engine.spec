# PyInstaller spec for the Galpi engine sidecar.
# The Claude CLI that ships inside claude-agent-sdk (_bundled, ~300 MB) is left out on purpose:
# Galpi uses the Claude Code the user installed and signed in to (see brain.find_cli).
from PyInstaller.utils.hooks import collect_submodules

hidden = collect_submodules("claude_agent_sdk") + collect_submodules("galpi_engine")

a = Analysis(
    ["run_engine.py"],
    pathex=["."],
    hiddenimports=hidden,
    # cryptography stays: claude_agent_sdk imports it through mcp
    excludes=["tkinter", "matplotlib", "numpy", "scipy", "PIL", "IPython", "pytest", "lxml",
              "fontTools", "uharfbuzz", "pymupdf.layout", "onnxruntime"],
    noarchive=False,
)
def _keep(name):
    n = name.replace("\\", "/")
    return "_bundled" not in n and "pymupdf/layout" not in n


a.datas = [d for d in a.datas if _keep(d[0])]
a.binaries = [b for b in a.binaries if _keep(b[0])]

pyz = PYZ(a.pure)
exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="galpi-engine",
    console=True,
    upx=False,
    strip=False,
)
