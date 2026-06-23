'use strict';

// EcoLogits Status Bar — surfaces the EcoLogits impact bar of the active
// Claude Code session in VSCode's native status bar.
//
// Why this exists: the Claude Code VSCode extension does not render Claude
// Code's custom `statusLine` in its panel (it's a terminal/TUI feature). This
// companion extension reproduces the data path the status line uses — it finds
// the active session's transcript, feeds the same JSON to `ecologits-bar.sh`,
// and renders the result here instead.

const vscode = require('vscode');
const cp = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

let statusItem;
let timer;
let output;

const ANSI = /\x1b\[[0-9;]*m/g;

function log(msg) {
  if (output) output.appendLine(`[${new Date().toISOString()}] ${msg}`);
}

function expandHome(p) {
  if (!p) return p;
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

function cfg() {
  return vscode.workspace.getConfiguration('ecologits');
}

// Pick the workspace folder to estimate for: the folder owning the active
// editor, else the first workspace folder.
function currentWorkspacePath() {
  const editor = vscode.window.activeTextEditor;
  if (editor) {
    const f = vscode.workspace.getWorkspaceFolder(editor.document.uri);
    if (f) return f.uri.fsPath;
  }
  const folders = vscode.workspace.workspaceFolders;
  if (folders && folders.length) return folders[0].uri.fsPath;
  return null;
}

// Claude Code stores transcripts under ~/.claude/projects/<encoded>/ where
// <encoded> is the absolute workspace path with every non-alphanumeric char
// replaced by '-'. Return the newest *.jsonl in that dir.
function findTranscript(wsPath) {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');
  if (!wsPath) return null;
  const encoded = wsPath.replace(/[^a-zA-Z0-9]/g, '-');
  const dir = path.join(projectsDir, encoded);

  const newestJsonl = (d) => {
    let best = null;
    let bestMtime = -1;
    let entries;
    try {
      entries = fs.readdirSync(d);
    } catch (_) {
      return null;
    }
    for (const name of entries) {
      if (!name.endsWith('.jsonl')) continue;
      const full = path.join(d, name);
      try {
        const st = fs.statSync(full);
        if (st.isFile() && st.mtimeMs > bestMtime) {
          bestMtime = st.mtimeMs;
          best = full;
        }
      } catch (_) { /* ignore */ }
    }
    return best;
  };

  if (fs.existsSync(dir)) {
    const t = newestJsonl(dir);
    if (t) return t;
  }

  // Fallback: scan every project dir and pick the newest transcript whose
  // recorded cwd matches this workspace (handles any encoding edge cases).
  let best = null;
  let bestMtime = -1;
  let subdirs;
  try {
    subdirs = fs.readdirSync(projectsDir);
  } catch (_) {
    return null;
  }
  for (const sub of subdirs) {
    const t = newestJsonl(path.join(projectsDir, sub));
    if (!t) continue;
    try {
      const st = fs.statSync(t);
      if (st.mtimeMs <= bestMtime) continue;
      if (transcriptCwd(t) === wsPath) {
        bestMtime = st.mtimeMs;
        best = t;
      }
    } catch (_) { /* ignore */ }
  }
  return best;
}

// Read the first recorded cwd in a transcript (cheap: only the head).
function transcriptCwd(file) {
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const head = buf.toString('utf8', 0, n);
    const m = head.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
    return m ? JSON.parse('"' + m[1] + '"') : null;
  } catch (_) {
    return null;
  } finally {
    if (fd !== undefined) try { fs.closeSync(fd); } catch (_) {}
  }
}

// Latest model id used in the transcript (so ecologits-bar can estimate the
// right model). Scans from the tail to stay cheap on large transcripts.
function latestModel(file) {
  try {
    const st = fs.statSync(file);
    const len = Math.min(st.size, 262144);
    const fd = fs.openSync(file, 'r');
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, st.size - len);
    fs.closeSync(fd);
    const tail = buf.toString('utf8');
    const matches = [...tail.matchAll(/"model":"(claude-[^"]+)"/g)];
    if (matches.length) return matches[matches.length - 1][1];
  } catch (_) { /* ignore */ }
  return null;
}

function runBar(scriptPath, payload) {
  return new Promise((resolve) => {
    const env = Object.assign({}, process.env);
    // Ensure jq / curl / awk are reachable even from a slim GUI launch env.
    env.PATH = [env.PATH || '', '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin']
      .filter(Boolean)
      .join(':');
    const child = cp.spawn('/bin/bash', [scriptPath], { env });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { log('spawn error: ' + e.message); resolve(null); });
    child.on('close', () => {
      if (err.trim()) log('bar stderr: ' + err.trim());
      resolve(out);
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

async function refresh() {
  if (!statusItem) return;
  const wsPath = currentWorkspacePath();
  const transcript = findTranscript(wsPath);
  if (!transcript) {
    statusItem.text = '$(leaf) EcoLogits: idle';
    statusItem.tooltip = 'No active Claude Code session transcript found for this workspace yet.';
    statusItem.show();
    return;
  }

  const scriptPath = expandHome(cfg().get('barScriptPath') || '~/.claude/ecologits-bar.sh');
  if (!fs.existsSync(scriptPath)) {
    statusItem.text = '$(warning) EcoLogits: script missing';
    statusItem.tooltip = `ecologits-bar.sh not found at ${scriptPath}.\nSet "ecologits.barScriptPath" or run the installer.`;
    statusItem.show();
    return;
  }

  const sessionId = path.basename(transcript, '.jsonl');
  const model = latestModel(transcript);
  const payload = {
    session_id: sessionId,
    transcript_path: transcript,
    workspace: { current_dir: wsPath },
  };
  if (model) payload.model = { id: model };

  const raw = await runBar(scriptPath, payload);
  const line = (raw || '').replace(ANSI, '').trim();
  if (!line) {
    statusItem.text = '$(leaf) EcoLogits';
    statusItem.tooltip = 'EcoLogits produced no output (the bar may still be warming up).';
    statusItem.show();
    return;
  }

  statusItem.text = `$(leaf) ${line}`;
  statusItem.tooltip = new vscode.MarkdownString(
    `**EcoLogits** — environmental impact of this Claude Code session\n\n` +
    `\`${line}\`\n\n` +
    `Session: \`${sessionId}\`${model ? `\nModel: \`${model}\`` : ''}\n\n` +
    `_Click to refresh._`
  );
  statusItem.show();
}

function restartTimer() {
  if (timer) clearInterval(timer);
  const secs = Math.max(3, Number(cfg().get('refreshIntervalSeconds')) || 15);
  timer = setInterval(() => { refresh().catch((e) => log('refresh error: ' + e.message)); }, secs * 1000);
}

function createStatusItem() {
  if (statusItem) statusItem.dispose();
  const alignment = cfg().get('alignment') === 'left'
    ? vscode.StatusBarAlignment.Left
    : vscode.StatusBarAlignment.Right;
  const priority = Number(cfg().get('priority')) || 100;
  statusItem = vscode.window.createStatusBarItem(alignment, priority);
  statusItem.command = 'ecologits.refresh';
  statusItem.name = 'EcoLogits';
}

function activate(context) {
  output = vscode.window.createOutputChannel('EcoLogits');
  createStatusItem();
  context.subscriptions.push(statusItem, output);

  context.subscriptions.push(
    vscode.commands.registerCommand('ecologits.refresh', () => {
      refresh().catch((e) => log('refresh error: ' + e.message));
    })
  );

  // Re-render promptly when the window regains focus or the active editor
  // changes (likely a new/different session became relevant).
  context.subscriptions.push(
    vscode.window.onDidChangeWindowState((s) => { if (s.focused) refresh(); }),
    vscode.window.onDidChangeActiveTextEditor(() => refresh())
  );

  // React to config changes (alignment/interval/script path).
  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (!e.affectsConfiguration('ecologits')) return;
      if (e.affectsConfiguration('ecologits.alignment') || e.affectsConfiguration('ecologits.priority')) {
        createStatusItem();
      }
      restartTimer();
      refresh();
    })
  );

  restartTimer();
  refresh().catch((e) => log('refresh error: ' + e.message));
}

function deactivate() {
  if (timer) clearInterval(timer);
}

module.exports = { activate, deactivate };
