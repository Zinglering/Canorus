// V6 RepoUpdater: supports /v5repo <url> [branch] and /v6repo <url> [branch]
// with untrusted-repository warning, dual confirmation (clickable [CONFIRM] or re-run within 60s),
// background daemon execution via Concurrency.executeAsync, git clone + GitHub zip fallback,
// Zip-Slip path guard, metadata.json validation, and safe backup-before-replace.

import {
    JavaArray,
    JavaBufferedInputStream,
    JavaBufferedReader,
    JavaByte,
    JavaFile,
    JavaFileOutputStream,
    JavaFiles,
    JavaInputStreamReader,
    JavaProcessBuilder,
    JavaStandardCharsets,
    JavaStandardCopyOption,
    JavaString,
    JavaTimeUnit,
    JavaURL,
    JavaZipInputStream,
    getMinecraft
} from '../core/Compat';
import { executeAsync, scheduleMain } from '../core/Concurrency';
import { createResourceTracker } from '../core/Resources';

const CONFIG_ROOT = 'CanorusConfig';
const REPO_STATE_FILE = 'repo.json';
const CONFIRM_WINDOW_MS = 60000;
const GIT_TIMEOUT_SEC = 45;
const HTTP_CONNECT_TIMEOUT_MS = 15000;
const HTTP_READ_TIMEOUT_MS = 30000;

const SAFE_URL_REGEX = /^https:\/\/[A-Za-z0-9._-]+(?::\d+)?\/[A-Za-z0-9._/@~+-]+$/;
const SAFE_BRANCH_REGEX = /^[A-Za-z0-9._/-]{1,100}$/;
const SAFE_MODULE_NAME_REGEX = /^[A-Za-z0-9_-]{1,32}$/;
const GITHUB_SHORTHAND_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_URL_REGEX = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:\/tree\/([A-Za-z0-9._/-]+))?\/?$/;

function chatV6(msg) {
    ChatLib.chat('&b[V6] &f' + msg);
}

function getModulesDir() {
    return new JavaFile(getMinecraft().gameDirectory, 'config/ChatTriggers/modules');
}

function loadRepoState() {
    try {
        if (!FileLib.exists(CONFIG_ROOT, REPO_STATE_FILE)) return null;
        const raw = FileLib.read(CONFIG_ROOT, REPO_STATE_FILE);
        if (!raw) return null;
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : null;
    } catch (error) {
        return null;
    }
}

function saveRepoState(state) {
    try {
        const dir = new JavaFile('./config/ChatTriggers/modules', CONFIG_ROOT);
        if (!dir.exists()) dir.mkdirs();
        FileLib.write(CONFIG_ROOT, REPO_STATE_FILE, JSON.stringify(state || {}, null, 2));
    } catch (error) {
        console.error('[V6 RepoUpdater Save Error]: ' + error);
    }
}

function normalizeRepoInput(rawUrl, rawBranch) {
    let url = String(rawUrl || '').trim();
    let branch = rawBranch ? String(rawBranch).trim() : '';

    if (!url) return { error: 'Missing repository URL.' };

    if (GITHUB_SHORTHAND_REGEX.test(url)) {
        url = 'https://github.com/' + url + '.git';
    }

    const ghMatch = url.match(GITHUB_URL_REGEX);
    if (ghMatch) {
        url = 'https://github.com/' + ghMatch[1] + '/' + ghMatch[2] + '.git';
        if (!branch && ghMatch[3]) branch = ghMatch[3];
    }

    if (!SAFE_URL_REGEX.test(url) || url.includes('..')) {
        return { error: 'Only valid https:// git repository URLs (or owner/repo) are allowed.' };
    }

    if (branch) {
        if (!SAFE_BRANCH_REGEX.test(branch) || branch.includes('..') || branch.startsWith('-')) {
            return { error: 'Invalid branch name: ' + branch };
        }
    }

    return { url, branch };
}

function deleteRecursively(file) {
    if (!file || !file.exists()) return;
    if (file.isDirectory()) {
        const children = file.listFiles();
        if (children) {
            for (let i = 0; i < children.length; i++) {
                deleteRecursively(children[i]);
            }
        }
    }
    file.delete();
}

function copyDirectoryContents(srcDir, destDir) {
    if (!destDir.exists()) destDir.mkdirs();
    const children = srcDir.listFiles();
    if (!children) return;

    for (let i = 0; i < children.length; i++) {
        const entry = children[i];
        const name = String(entry.getName());
        if (name === '.git' || name === '.github' || name === 'v5changes') continue;

        const target = new JavaFile(destDir, name);
        if (entry.isDirectory()) {
            copyDirectoryContents(entry, target);
        } else {
            JavaFiles.copy(entry.toPath(), target.toPath(), JavaStandardCopyOption.REPLACE_EXISTING);
        }
    }
}

function runGitClone(url, branch, destDir) {
    const cmd = ['git', 'clone', '--depth', '1'];
    if (branch) {
        cmd.push('--branch', branch);
    }
    cmd.push('--', url, String(destDir.getAbsolutePath()));

    const pb = new JavaProcessBuilder(cmd);
    pb.redirectErrorStream(true);
    const proc = pb.start();

    let output = '';
    const reader = new JavaBufferedReader(new JavaInputStreamReader(proc.getInputStream(), JavaStandardCharsets.UTF_8));
    try {
        let line;
        while ((line = reader.readLine()) !== null) {
            output += line + '\n';
        }
    } finally {
        try {
            reader.close();
        } catch (error) {}
    }

    const finished = proc.waitFor(GIT_TIMEOUT_SEC, JavaTimeUnit.SECONDS);
    if (!finished) {
        proc.destroyForcibly();
        throw new Error('git clone timed out after ' + GIT_TIMEOUT_SEC + 's');
    }

    const exitCode = proc.exitValue();
    if (exitCode !== 0) {
        throw new Error('git clone failed (exit ' + exitCode + '): ' + output.trim().slice(0, 220));
    }

    return destDir;
}

function downloadAndExtractZip(zipUrl, destDir) {
    const conn = new JavaURL(zipUrl).openConnection();
    conn.setConnectTimeout(HTTP_CONNECT_TIMEOUT_MS);
    conn.setReadTimeout(HTTP_READ_TIMEOUT_MS);
    conn.setInstanceFollowRedirects(true);
    conn.setRequestProperty('User-Agent', 'V6-RepoUpdater');

    const code = conn.getResponseCode();
    if (code < 200 || code >= 300) {
        throw new Error('HTTP ' + code + ' fetching ' + zipUrl);
    }

    if (!destDir.exists()) destDir.mkdirs();
    const canonicalDest = String(destDir.getCanonicalPath()) + JavaFile.separator;
    const zis = new JavaZipInputStream(new JavaBufferedInputStream(conn.getInputStream()));
    const buffer = JavaArray.newInstance(JavaByte.TYPE, 8192);
    let topDirName = null;

    try {
        let entry;
        while ((entry = zis.getNextEntry()) !== null) {
            const entryName = String(entry.getName());
            const slashIdx = entryName.indexOf('/');
            if (slashIdx > 0 && !topDirName) topDirName = entryName.substring(0, slashIdx);

            const outFile = new JavaFile(destDir, entryName);
            const canonicalOut = String(outFile.getCanonicalPath());
            if (!canonicalOut.startsWith(canonicalDest)) {
                throw new Error('Blocked unsafe zip entry path: ' + entryName);
            }

            if (entry.isDirectory()) {
                outFile.mkdirs();
            } else {
                const parent = outFile.getParentFile();
                if (parent && !parent.exists()) parent.mkdirs();
                const fos = new JavaFileOutputStream(outFile);
                try {
                    let count;
                    while ((count = zis.read(buffer)) !== -1) {
                        fos.write(buffer, 0, count);
                    }
                } finally {
                    fos.close();
                }
            }
            zis.closeEntry();
        }
    } finally {
        try {
            zis.close();
        } catch (error) {}
    }

    if (topDirName) {
        const extractedRoot = new JavaFile(destDir, topDirName);
        if (extractedRoot.exists() && extractedRoot.isDirectory()) return extractedRoot;
    }
    return destDir;
}

function fetchRepository(url, branch, stagingDir) {
    try {
        return { root: runGitClone(url, branch, stagingDir), method: 'git' };
    } catch (gitErr) {
        const ghMatch = url.match(GITHUB_URL_REGEX);
        if (!ghMatch) throw gitErr;

        const owner = ghMatch[1];
        const repo = ghMatch[2];
        const branches = branch ? [branch] : ['main', 'master'];
        let lastErr = gitErr;

        for (let i = 0; i < branches.length; i++) {
            const candidateDir = new JavaFile(stagingDir.getParentFile(), stagingDir.getName() + '_zip_' + i);
            try {
                const zipUrl = 'https://github.com/' + owner + '/' + repo + '/archive/refs/heads/' + branches[i] + '.zip';
                const extracted = downloadAndExtractZip(zipUrl, candidateDir);
                return { root: extracted, method: 'zip:' + branches[i], cleanupDir: candidateDir };
            } catch (zipErr) {
                deleteRecursively(candidateDir);
                lastErr = zipErr;
            }
        }
        throw lastErr;
    }
}

function resolveModuleRoot(repoRoot) {
    const candidates = [repoRoot, new JavaFile(repoRoot, 'Canorus'), new JavaFile(repoRoot, 'V6'), new JavaFile(repoRoot, 'V5')];
    for (let i = 0; i < candidates.length; i++) {
        const dir = candidates[i];
        const metaFile = new JavaFile(dir, 'metadata.json');
        if (metaFile.exists() && metaFile.isFile()) {
            const raw = new JavaString(JavaFiles.readAllBytes(metaFile.toPath()), JavaStandardCharsets.UTF_8);
            const meta = JSON.parse(String(raw));
            if (!meta || typeof meta !== 'object' || !meta.entry) {
                throw new Error('Invalid metadata.json (missing entry field).');
            }
            const entryFile = new JavaFile(dir, String(meta.entry));
            if (!entryFile.exists()) {
                throw new Error('Module entry file missing: ' + meta.entry);
            }
            const modName = String(meta.name || 'V6').trim();
            if (!SAFE_MODULE_NAME_REGEX.test(modName)) {
                throw new Error('Unsafe module name in metadata.json: ' + modName);
            }
            return { sourceDir: dir, meta, targetName: modName };
        }
    }
    throw new Error('No valid ChatTriggers metadata.json found at repository root, /V6, or /V5.');
}

class RepoUpdaterService {
    constructor() {
        this._pending = null;
        this._inProgress = false;

        this._resources = createResourceTracker('V6RepoUpdater');
        this._resources.command('v6repo', (...args) => this.handleCommand('v6repo', args));
        this._resources.command('v5repo', (...args) => this.handleCommand('v5repo', args));
        this._resources.onCleanup(() => {
            this._pending = null;
        });
        this._resources.activate();
    }

    _sendWarning(cmdName, pending) {
        const branchLabel = pending.branch ? pending.branch : 'default';
        ChatLib.chat('&8&m----------------------------------------------------');
        ChatLib.chat('&c&l[WARNING] UNTRUSTED GIT REPOSITORY');
        ChatLib.chat('&eLoading code from an external repository executes arbitrary');
        ChatLib.chat('&eJavaScript/Java code on your machine and can steal accounts or files.');
        ChatLib.chat('&7Repository: &f' + pending.url);
        ChatLib.chat('&7Branch: &f' + branchLabel);
        ChatLib.chat('&7Only proceed if you &lpersonally trust &7and audited this repository.');
        ChatLib.chat(
            new TextComponent(
                { text: '[V6] ', color: 'aqua' },
                {
                    text: '[CONFIRM REPO UPDATE]',
                    color: 'green',
                    bold: true,
                    underline: true,
                    clickEvent: { action: 'run_command', value: '/' + cmdName + ' confirm ' + pending.token },
                    hoverEvent: {
                        action: 'show_text',
                        value: 'Confirm that you trust ' + pending.url + ' and install updates from it.',
                    },
                },
                { text: '   ', color: 'gray' },
                {
                    text: '[CANCEL]',
                    color: 'red',
                    bold: true,
                    underline: true,
                    clickEvent: { action: 'run_command', value: '/' + cmdName + ' cancel' },
                    hoverEvent: { action: 'show_text', value: 'Cancel this pending repository change.' },
                }
            )
        );
        ChatLib.chat(
            '&7Or re-run &f/' +
                cmdName +
                ' ' +
                pending.url +
                (pending.branch ? ' ' + pending.branch : '') +
                ' &7within 60s to confirm.'
        );
        ChatLib.chat('&8&m----------------------------------------------------');
    }

    _install(url, branch) {
        if (this._inProgress) {
            chatV6('&eA repository update is already running. Please wait.');
            return;
        }
        this._inProgress = true;
        chatV6('Fetching repository &b' + url + (branch ? ' &7(' + branch + ')' : '') + '&f...');

        const modulesDir = getModulesDir();
        const stagingDir = new JavaFile(modulesDir, CONFIG_ROOT + '/repo_staging_' + Date.now());

        executeAsync('V6RepoUpdate', () => {
            let extraCleanup = null;
            try {
                const fetched = fetchRepository(url, branch, stagingDir);
                extraCleanup = fetched.cleanupDir || null;
                const resolved = resolveModuleRoot(fetched.root);

                const targetDir = new JavaFile(modulesDir, resolved.targetName);
                const backupDir = new JavaFile(modulesDir, CONFIG_ROOT + '/repo_backup_' + resolved.targetName);
                deleteRecursively(backupDir);

                if (targetDir.exists()) {
                    copyDirectoryContents(targetDir, backupDir);
                    deleteRecursively(targetDir);
                }
                copyDirectoryContents(resolved.sourceDir, targetDir);

                const state = {
                    url,
                    branch: branch || '',
                    targetModule: resolved.targetName,
                    version: String(resolved.meta.version || 'unknown'),
                    method: fetched.method,
                    updatedAt: new Date().toISOString(),
                };

                scheduleMain(() => {
                    saveRepoState(state);
                    chatV6('&aUpdated &f' + resolved.targetName + ' &7(v' + state.version + ') &afrom &f' + url + '&a.');
                    ChatLib.chat(
                        new TextComponent(
                            { text: '[V6] ', color: 'aqua' },
                            {
                                text: '[RELOAD NOW (/ct reload)]',
                                color: 'green',
                                bold: true,
                                underline: true,
                                clickEvent: { action: 'run_command', value: '/ct reload' },
                                hoverEvent: { action: 'show_text', value: 'Reload ChatTriggers modules to apply the update.' },
                            }
                        )
                    );
                }, 0);
            } catch (error) {
                const msg = String(error && error.message ? error.message : error);
                console.error('[V6 RepoUpdater Error]: ' + msg);
                scheduleMain(() => {
                    chatV6('&cRepo update failed: &f' + msg);
                }, 0);
            } finally {
                deleteRecursively(stagingDir);
                if (extraCleanup) deleteRecursively(extraCleanup);
                this._inProgress = false;
            }
        });
    }

    handleCommand(cmdName, rawArgs) {
        const cleaned = [];
        const list = rawArgs || [];
        for (let i = 0; i < list.length; i++) {
            const part = String(list[i] || '').trim();
            if (part) cleaned.push(part);
        }

        const first = cleaned.length > 0 ? cleaned[0].toLowerCase() : 'status';

        if (first === 'status' || first === 'help') {
            const saved = loadRepoState();
            chatV6('&bCustom Repository Updater:');
            if (saved && saved.url) {
                chatV6('&7Active Repo: &f' + saved.url + (saved.branch ? ' &7(' + saved.branch + ')' : ''));
                chatV6(
                    '&7Target Module: &f' +
                        (saved.targetModule || 'V6') +
                        ' &7v' +
                        (saved.version || '?') +
                        ' &8| &7Updated: &f' +
                        (saved.updatedAt || 'unknown')
                );
            } else {
                chatV6('&7Active Repo: &fDefault (no custom repo configured)');
            }
            chatV6('&7Usage: &f/' + cmdName + ' <https-url|owner/repo> [branch]');
            chatV6('&7Other: &f/' + cmdName + ' update &8| &f/' + cmdName + ' reset &8| &f/' + cmdName + ' cancel');
            return;
        }

        if (first === 'cancel') {
            if (!this._pending) {
                chatV6('&7No pending repository change to cancel.');
                return;
            }
            this._pending = null;
            chatV6('&eCancelled pending repository update.');
            return;
        }

        if (first === 'reset') {
            this._pending = null;
            saveRepoState({});
            chatV6('&aCleared custom repository configuration.');
            return;
        }

        if (first === 'update') {
            const saved = loadRepoState();
            if (!saved || !saved.url) {
                chatV6('&cNo custom repository configured. Run &f/' + cmdName + ' <url> &cfirst.');
                return;
            }
            this._install(saved.url, saved.branch || '');
            return;
        }

        if (first === 'confirm') {
            const suppliedToken = cleaned[1] || '';
            if (!this._pending || Date.now() > this._pending.expiresAt) {
                this._pending = null;
                chatV6('&cNo active repository confirmation (or it expired). Run &f/' + cmdName + ' <url> &cagain.');
                return;
            }
            if (suppliedToken !== this._pending.token) {
                chatV6('&cConfirmation token mismatch. Click the button or re-run &f/' + cmdName + ' <url>&c.');
                return;
            }
            const confirmed = this._pending;
            this._pending = null;
            this._install(confirmed.url, confirmed.branch);
            return;
        }

        const parsed = normalizeRepoInput(cleaned[0], cleaned[1]);
        if (parsed.error) {
            chatV6('&c' + parsed.error);
            return;
        }

        const now = Date.now();
        if (
            this._pending &&
            now <= this._pending.expiresAt &&
            this._pending.url === parsed.url &&
            this._pending.branch === parsed.branch
        ) {
            const confirmed = this._pending;
            this._pending = null;
            this._install(confirmed.url, confirmed.branch);
            return;
        }

        this._pending = {
            url: parsed.url,
            branch: parsed.branch,
            token: String(Math.floor(100000 + Math.random() * 900000)),
            expiresAt: now + CONFIRM_WINDOW_MS,
        };
        this._sendWarning(cmdName, this._pending);
    }
}

export const RepoUpdater = new RepoUpdaterService();
