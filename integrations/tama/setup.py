#!/usr/bin/env python3
"""Install the verified standard Inkling runtime without hidden side effects."""
from __future__ import annotations
import argparse, hashlib, json, os, plistlib, shutil, subprocess, sys, tempfile, urllib.request
from pathlib import Path

RUNTIME_URL = "https://github.com/ggml-org/llama.cpp/releases/download/b13638/llama-b13638-bin-macos-arm64.tar.gz"
RUNTIME_SIZE = 17_904_633
RUNTIME_SHA = "39eb218b6bc096a6697427407d19c45969eb9e2f7eb4e1d1bb767f7807746c0a"
MODEL_URL = "https://huggingface.co/ggml-org/Inkling-2-Mini-GGUF/resolve/0bdc580634ceac4c4d921f452777bf44228de9af/Inkling-2-Mini-IQ4_NL.gguf?download=true"
MODEL_SIZE = 17_627_940_768
MODEL_SHA = "cbdf3fa9dc50a4124977980f37da4f1fa764b0cfe800d275cd43d26ce2a81af4"
MODEL_REVISION = "0bdc580634ceac4c4d921f452777bf44228de9af"
LABEL = "com.tama-cortex.tama"
MODEL_LABEL = "com.tama-cortex.tama-model"


def root() -> Path:
    return Path(os.environ.get("TAMA_HOME", Path.home() / ".tama-cortex" / "tama")).expanduser()


def sh(command: list[str]) -> str:
    return subprocess.check_output(command, text=True, stderr=subprocess.STDOUT).strip()


def digest(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""): h.update(block)
    return h.hexdigest()


def fetch(url: str, path: Path, expected_size: int, expected_sha: str) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "tama-cortex/0.1"})
    with urllib.request.urlopen(request, timeout=120) as response, path.open("wb") as output:
        total = 0
        while True:
            block = response.read(1024 * 1024)
            if not block: break
            total += len(block)
            if total > expected_size: raise RuntimeError(f"download exceeded expected size for {path.name}")
            output.write(block)
    if total != expected_size or digest(path) != expected_sha:
        path.unlink(missing_ok=True)
        raise RuntimeError(f"digest or size mismatch for {path.name}")


def plist(label: str, args: list[str], working: Path, log: Path, *, env: dict[str, str]) -> bytes:
    # launchctl can otherwise carry the installer's entire shell environment into a
    # daemon. Start through env -i so credentials and unrelated variables never reach it.
    program = ["/usr/bin/env", "-i", *[f"{key}={value}" for key, value in env.items()], *args]
    data = {"Label": label, "ProgramArguments": program, "WorkingDirectory": str(working), "RunAtLoad": True, "KeepAlive": True, "ThrottleInterval": 15, "StandardOutPath": str(log), "StandardErrorPath": str(log)}
    return plistlib.dumps(data, fmt=plistlib.FMT_XML)


def launch(agent: Path, label: str, content: bytes) -> None:
    agent.parent.mkdir(parents=True, exist_ok=True)
    if agent.exists():
        old = agent.with_suffix(agent.suffix + ".bak")
        if not old.exists(): shutil.copy2(agent, old)
    temporary = agent.with_suffix(agent.suffix + ".tmp")
    temporary.write_bytes(content); os.replace(temporary, agent)
    domain = f"gui/{os.getuid()}"
    subprocess.run(["launchctl", "bootout", f"{domain}/{label}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    # bootout is asynchronous on macOS. Avoid the transient EIO that occurs when
    # bootstrap races the old service's teardown.
    for _ in range(50):
        probe = subprocess.run(["launchctl", "print", f"{domain}/{label}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if probe.returncode != 0: break
        import time; time.sleep(0.1)
    for attempt in range(3):
        result = subprocess.run(["launchctl", "bootstrap", domain, str(agent)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        if result.returncode == 0: return
        if attempt < 2:
            import time; time.sleep(0.5)
    raise RuntimeError(f"launchctl bootstrap failed for {label}: {result.stdout.strip()}")


def mcp_config(path: Path, command: Path) -> None:
    marker = "# tama-cortex-local-mcp"
    text = path.read_text() if path.exists() else ""
    if marker in text: return
    addition = f'''\n{marker}\n[mcp_servers.tama]\ncommand = "{command}"\nargs = ["mcp"]\nstartup_timeout_sec = 30\ntool_timeout_sec = 240\n'''
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists(): shutil.copy2(path, path.with_suffix(path.suffix + ".tama.bak"))
    path.write_text(text.rstrip() + addition)


def main() -> int:
    parser = argparse.ArgumentParser(description="install Tama v1 local Inkling runtime")
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--no-model", action="store_true", help="install the ledger and T3 bridge without downloading weights")
    parser.add_argument("--no-launch", action="store_true")
    args = parser.parse_args()
    target = root(); runtime = target / "runtime"; model = target / "models" / "Inkling-2-Mini-IQ4_NL.gguf"
    python = sys.executable
    print("Tama v1")
    print(f"  state       {target}")
    print(f"  model       {model} (standard Inkling 2 Mini IQ4_NL)")
    print(f"  model size  {MODEL_SIZE / 1_000_000_000:.2f} GB")
    print(f"  runtime     llama.cpp b13638")
    print(f"  service     127.0.0.1:11435 model, 127.0.0.1:11436 Tama API")
    print(f"  T3 MCP      ~/.codex/config.toml -> ~/.local/bin/tama mcp")
    if not args.apply:
        print("dry run: nothing is changed. Pass --apply to install.")
        return 0
    target.mkdir(parents=True, exist_ok=True); os.chmod(target, 0o700)
    for log_name in ("model.log", "tama.log"):
        log_path = target / log_name
        if log_path.exists(): os.chmod(log_path, 0o600)
    (target / "key").write_text((target / "key").read_text() if (target / "key").exists() else __import__('secrets').token_urlsafe(32)); os.chmod(target / "key", 0o600)
    wrapper = Path.home() / ".local/bin/tama"; wrapper.parent.mkdir(parents=True, exist_ok=True)
    source = Path(__file__).with_name("tama.py").resolve()
    wrapper.unlink(missing_ok=True); wrapper.symlink_to(source)
    if not args.no_model:
        runtime.mkdir(parents=True, exist_ok=True); (target / "models").mkdir(parents=True, exist_ok=True)
        archive = target / "llama-b13638.tar.gz"
        if not archive.exists() or archive.stat().st_size != RUNTIME_SIZE or digest(archive) != RUNTIME_SHA:
            print("downloading llama.cpp b13638 ...", flush=True); fetch(RUNTIME_URL, archive, RUNTIME_SIZE, RUNTIME_SHA)
        bundle = target / "runtime-unpacked"
        if not bundle.exists():
            import tarfile
            bundle.mkdir()
            with tarfile.open(archive) as tar: tar.extractall(bundle, filter="data")
        cli = next(bundle.rglob("llama-server"), None)
        if cli is None: raise RuntimeError("llama-server missing from verified archive")
        if not model.exists() or model.stat().st_size != MODEL_SIZE or digest(model) != MODEL_SHA:
            print("downloading standard Inkling 2 Mini ...", flush=True); fetch(MODEL_URL, model, MODEL_SIZE, MODEL_SHA)
        manifest = {"version": "0.1.0", "model": "thinkingmachines/Inkling-2-Mini:iq4_nl", "model_variant": "standard", "model_revision": MODEL_REVISION, "weights_digest": MODEL_SHA, "weights_size": MODEL_SIZE, "weights_mutable": False, "adapter": {"status": "not-supported", "reason": "No verified Inkling training backend is installed."}, "runtime": "llama.cpp b13638", "runtime_digest": RUNTIME_SHA}
        (target / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n"); os.chmod(target / "manifest.json", 0o600)
        if not args.no_launch:
            launch(Path.home() / "Library/LaunchAgents" / f"{MODEL_LABEL}.plist", MODEL_LABEL, plist(MODEL_LABEL, [str(cli), "--model", str(model), "--host", "127.0.0.1", "--port", "11435", "--ctx-size", "8192", "--jinja", "--no-webui"], target, target / "model.log", env={"HOME": str(Path.home()), "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"}))
    else:
        # --no-model is a control-plane reinstall. Never erase an installed model manifest.
        if not (target / "manifest.json").exists():
            (target / "manifest.json").write_text(json.dumps({"version": "0.1.0", "model": "uninstalled", "weights_mutable": False, "adapter": {"status": "not-supported"}}, indent=2) + "\n")
    if not args.no_launch:
            launch(Path.home() / "Library/LaunchAgents" / f"{LABEL}.plist", LABEL, plist(LABEL, [python, str(source), "serve", "--host", "127.0.0.1", "--port", "11436"], target, target / "tama.log", env={"HOME": str(Path.home()), "PATH": "/Users/cruecial/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "TAMA_HOME": str(target), "TAMA_MODEL_URL": "http://127.0.0.1:11435", "TAMA_INCLUDE_CORTEX": "1", "TAMA_CORTEX_MODE": "workstream", "CORTEX_AGENT": "tama-local", "CORTEX_MODEL": "thinkingmachines/Inkling-2-Mini:iq4_nl", "CORTEX_HARNESS": "tama-local", "CORTEX_WORKSTREAM": "tama-v1", "TAMA_CORTEX_COMMAND": "/Users/cruecial/.local/bin/cortex"}))
    config = Path.home() / ".codex/config.toml"; mcp_config(config, wrapper)
    print("installed Tama v1")
    print("  model and Tama API listen on loopback only")
    print("  accepted lessons stay in SQLite and are never written into weights")
    print("  T3 Code MCP entry added to ~/.codex/config.toml")
    return 0


if __name__ == "__main__":
    try: raise SystemExit(main())
    except (OSError, RuntimeError, ValueError) as error:
        print(f"setup-tama: {error}", file=sys.stderr); raise SystemExit(1)
