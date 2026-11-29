import { App, Menu, Modal, Notice, Plugin, Setting, SuggestModal, debounce, setIcon } from "obsidian";

interface Appearance {
	/** Community theme name. undefined = use default; "" = Obsidian's built-in theme. */
	theme?: string;
	/** "obsidian" (dark) | "moonstone" (light). undefined = use default. */
	mode?: string;
	/** Hex accent color, e.g. "#7c3aed". undefined/"" = theme's own accent. */
	accent?: string;
}

interface Workspace {
	id: string;
	name: string;
	/** Lucide icon name (e.g. "briefcase") or any short text/emoji. Empty = initials. */
	icon: string;
	/** Serialized main-area layout (from workspace.getLayout().main). null = never opened yet. */
	main: any | null;
	active: string | null;
	appearance?: Appearance;
}

interface PluginData {
	workspaces: Workspace[];
	activeId: string | null;
	/** Theme + mode used by workspaces that don't override them. Captured once from Obsidian's settings. */
	defaultAppearance?: { theme: string; mode: string };
}

const DEFAULT_DATA: PluginData = { workspaces: [], activeId: null };

const BACKUP_EVERY_MS = 30 * 60 * 1000;
const BACKUPS_KEPT = 30;

const rid = () => Math.random().toString(36).slice(2, 10);

export default class ZenWorkspaces extends Plugin {
	data!: PluginData;
	private switching = false;
	private stripEl: HTMLElement | null = null;
	private statusEl!: HTMLElement;
	private accentStyleEl: HTMLStyleElement | null = null;
	private lastBackup = 0;

	private autoSave = debounce(
		() => {
			if (this.switching) return;
			this.captureCurrent();
			this.persist();
		},
		400,
		true
	);

	async onload() {
		this.data = Object.assign({}, DEFAULT_DATA, await this.loadData());

		this.statusEl = this.addStatusBarItem();
		this.statusEl.addClass("zen-ws-status", "mod-clickable");
		this.statusEl.onclick = () => new WorkspaceSuggest(this.app, this).open();

		this.app.workspace.onLayoutReady(async () => {
			if (!this.data.defaultAppearance) this.data.defaultAppearance = this.readAppearance();
			if (this.data.workspaces.length === 0) {
				const ws = this.makeWorkspace("Main");
				this.data.workspaces.push(ws);
				this.data.activeId = ws.id;
				this.captureCurrent();
			}
			if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
			await this.backup("startup");
			await this.persist();
			this.applyAppearance(this.current()!);
			this.render();

			this.registerEvent(
				this.app.workspace.on("layout-change", () => {
					if (!this.stripEl?.isConnected) this.render();
					this.autoSave();
				})
			);
			this.registerEvent(this.app.workspace.on("quit", () => this.captureCurrent()));
		});

		this.registerCommands();
	}

	onunload() {
		if (!this.switching && this.current()) {
			this.captureCurrent();
			this.saveData(this.data);
		}
		this.stripEl?.remove();
		this.accentStyleEl?.remove();
	}

	// ---------- core ----------

	current(): Workspace | undefined {
		return this.data.workspaces.find((w) => w.id === this.data.activeId);
	}

	makeWorkspace(name: string, icon = ""): Workspace {
		return { id: rid(), name, icon, main: null, active: null };
	}

	captureCurrent() {
		const ws = this.current();
		if (!ws) return;
		const layout = this.app.workspace.getLayout();
		ws.main = layout.main;
		ws.active = (layout.active as string) ?? null;
	}

	async persist() {
		await this.saveData(this.data);
		if (Date.now() - this.lastBackup > BACKUP_EVERY_MS) await this.backup("auto");
	}

	/** Load a workspace's saved tabs into the main area (blank single tab if it has none yet). */
	private async applyLayout(target: Workspace) {
		const fresh = !target.main;
		if (fresh) {
			const blank = emptyMain();
			target.main = blank.main;
			target.active = blank.active;
		}
		const layout = this.app.workspace.getLayout();
		layout.main = target.main;
		if (target.active) layout.active = target.active;
		await this.app.workspace.changeLayout(layout);
		if (fresh) this.captureCurrent();
	}

	async switchTo(id: string) {
		if (this.switching || id === this.data.activeId) return;
		const target = this.data.workspaces.find((w) => w.id === id);
		if (!target) return;

		this.switching = true;
		this.autoSave.cancel();
		try {
			this.captureCurrent();
			this.data.activeId = id;
			this.render();
			this.applyAppearance(target);
			await this.applyLayout(target);
			await this.persist();
		} catch (e) {
			console.error("Zen Workspaces: switch failed", e);
			new Notice("Zen Workspaces: couldn't switch workspace (see console).");
		} finally {
			this.switching = false;
			this.render();
		}
	}

	cycle(dir: 1 | -1) {
		const list = this.data.workspaces;
		if (list.length < 2) return;
		const i = list.findIndex((w) => w.id === this.data.activeId);
		this.switchTo(list[(i + dir + list.length) % list.length].id);
	}

	async createWorkspace(switchToIt = true) {
		const res = await promptWorkspace(this, "New workspace", { name: "", icon: "", appearance: {} });
		if (!res) return;
		const ws = this.makeWorkspace(res.name, res.icon);
		ws.appearance = res.appearance;
		this.data.workspaces.push(ws);
		await this.persist();
		this.render();
		if (switchToIt) await this.switchTo(ws.id);
	}

	async editWorkspace(ws: Workspace) {
		const res = await promptWorkspace(this, "Edit workspace", { name: ws.name, icon: ws.icon, appearance: ws.appearance ?? {} });
		if (!res) return;
		ws.name = res.name;
		ws.icon = res.icon;
		ws.appearance = res.appearance;
		await this.persist();
		if (ws.id === this.data.activeId) this.applyAppearance(ws);
		this.render();
	}

	async deleteWorkspace(ws: Workspace) {
		if (this.data.workspaces.length < 2) {
			new Notice("Can't delete the only workspace.");
			return;
		}
		await this.backup("before-delete");
		if (ws.id === this.data.activeId) {
			const other = this.data.workspaces.find((w) => w.id !== ws.id)!;
			await this.switchTo(other.id);
		}
		this.data.workspaces = this.data.workspaces.filter((w) => w.id !== ws.id);
		await this.persist();
		this.render();
	}

	async moveWorkspace(ws: Workspace, dir: 1 | -1) {
		const list = this.data.workspaces;
		const i = list.indexOf(ws);
		const j = i + dir;
		if (j < 0 || j >= list.length) return;
		[list[i], list[j]] = [list[j], list[i]];
		await this.persist();
		this.render();
	}

	/** Move the active tab into another workspace's saved layout. */
	async moveActiveTabTo(target: Workspace) {
		const leaf = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
		if (!leaf || target.id === this.data.activeId) return;
		const state = leaf.getViewState();
		if (!target.main) {
			target.main = {
				id: rid(),
				type: "split",
				direction: "vertical",
				children: [{ id: rid(), type: "tabs", children: [] }],
			};
		}
		const tabs = findFirstTabs(target.main);
		if (!tabs) {
			new Notice("Couldn't find a tab group in that workspace.");
			return;
		}
		const leafId = rid();
		tabs.children.push({ id: leafId, type: "leaf", state });
		tabs.currentTab = tabs.children.length - 1;
		target.active = leafId;
		leaf.detach();
		this.captureCurrent();
		await this.persist();
		new Notice(`Moved tab to "${target.name}"`);
	}

	// ---------- appearance ----------

	readAppearance(): { theme: string; mode: string } {
		const a = this.app as any;
		return { theme: a.customCss?.theme ?? "", mode: a.vault.getConfig("theme") ?? "obsidian" };
	}

	installedThemes(): string[] {
		const themes = (this.app as any).customCss?.themes ?? {};
		return Object.keys(themes).sort((x, y) => x.localeCompare(y));
	}

	/** Apply a workspace's theme / light-dark mode / accent, falling back to the defaults. */
	applyAppearance(ws: Workspace) {
		const a = this.app as any;
		const def = this.data.defaultAppearance ?? this.readAppearance();
		const theme = ws.appearance?.theme ?? def.theme;
		const mode = ws.appearance?.mode ?? def.mode;
		const cur = this.readAppearance();
		try {
			if (theme !== cur.theme && a.customCss?.setTheme) a.customCss.setTheme(theme);
			if (mode !== cur.mode) {
				if (typeof a.changeTheme === "function") a.changeTheme(mode);
				else if (typeof a.setTheme === "function") a.setTheme(mode);
				else { a.vault.setConfig("theme", mode); a.updateTheme?.(); }
			}
		} catch (e) {
			console.error("Zen Workspaces: couldn't apply theme", e);
		}
		this.applyAccent(ws.appearance?.accent);
	}

	private applyAccent(hex?: string) {
		const hsl = hex ? hexToHsl(hex) : null;
		if (!hsl) {
			this.accentStyleEl?.remove();
			this.accentStyleEl = null;
			return;
		}
		if (!this.accentStyleEl) this.accentStyleEl = document.head.createEl("style", { attr: { id: "zen-ws-accent" } });
		const [h, s, l] = hsl;
		this.accentStyleEl.textContent =
			`body { --accent-h: ${h} !important; --accent-s: ${s}% !important; --accent-l: ${l}% !important; }`;
	}

	// ---------- backups ----------

	private backupDir() {
		return `${this.manifest.dir}/backups`;
	}

	/** Write a timestamped snapshot of all workspaces; keeps the newest BACKUPS_KEPT. Never throws. */
	async backup(reason: string) {
		try {
			const ad = this.app.vault.adapter;
			const dir = this.backupDir();
			if (!(await ad.exists(dir))) await ad.mkdir(dir);
			await ad.write(`${dir}/${timestamp()}_${reason}.json`, JSON.stringify(this.data, null, 1));
			this.lastBackup = Date.now();
			const files = (await this.listBackups()).slice(BACKUPS_KEPT);
			for (const f of files) await ad.remove(f);
		} catch (e) {
			console.error("Zen Workspaces: backup failed", e);
		}
	}

	/** Backup file paths, newest first. */
	async listBackups(): Promise<string[]> {
		const ad = this.app.vault.adapter;
		const dir = this.backupDir();
		if (!(await ad.exists(dir))) return [];
		const { files } = await ad.list(dir);
		return files.filter((f) => f.endsWith(".json")).sort().reverse();
	}

	async restoreBackup(path: string) {
		let parsed: PluginData;
		try {
			parsed = JSON.parse(await this.app.vault.adapter.read(path));
			if (!Array.isArray(parsed.workspaces) || parsed.workspaces.length === 0) throw new Error("no workspaces in file");
		} catch (e) {
			console.error("Zen Workspaces: bad backup", e);
			new Notice("That backup couldn't be read.");
			return;
		}
		this.captureCurrent();
		await this.backup("before-restore");
		this.switching = true;
		this.autoSave.cancel();
		try {
			this.data = Object.assign({}, DEFAULT_DATA, parsed);
			if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
			const ws = this.current()!;
			this.applyAppearance(ws);
			await this.applyLayout(ws);
			await this.saveData(this.data);
			new Notice(`Restored ${this.data.workspaces.length} workspace(s) from backup.`);
		} catch (e) {
			console.error("Zen Workspaces: restore failed", e);
			new Notice("Restore failed (see console). Your previous state was backed up first.");
		} finally {
			this.switching = false;
			this.render();
		}
	}

	// ---------- UI ----------

	render() {
		const ws = this.current();
		this.statusEl.setText(ws ? `◆ ${ws.name}` : "");
		this.renderStrip();
	}

	private renderStrip() {
		const host: HTMLElement | undefined = (this.app.workspace.leftSplit as any)?.containerEl;
		if (!host) return;
		if (!this.stripEl || this.stripEl.parentElement !== host) {
			this.stripEl?.remove();
			this.stripEl = host.createDiv({ cls: "zen-ws-strip" });
			this.stripEl.addEventListener(
				"wheel",
				(e: WheelEvent) => {
					e.preventDefault();
					if (Math.abs(e.deltaY) + Math.abs(e.deltaX) < 4) return;
					this.cycle((e.deltaY || e.deltaX) > 0 ? 1 : -1);
				},
				{ passive: false }
			);
		}
		const strip = this.stripEl;
		strip.empty();

		for (const ws of this.data.workspaces) {
			const btn = strip.createDiv({ cls: "zen-ws-btn" });
			if (ws.id === this.data.activeId) btn.addClass("is-active");
			btn.setAttr("aria-label", ws.name);
			renderIcon(btn, ws);
			btn.onclick = () => this.switchTo(ws.id);
			btn.oncontextmenu = (e) => {
				const menu = new Menu();
				menu.addItem((i) => i.setTitle("Edit name / icon / theme").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
				menu.addItem((i) => i.setTitle("Move left").setIcon("arrow-left").onClick(() => this.moveWorkspace(ws, -1)));
				menu.addItem((i) => i.setTitle("Move right").setIcon("arrow-right").onClick(() => this.moveWorkspace(ws, 1)));
				menu.addSeparator();
				menu.addItem((i) => i.setTitle("Delete workspace").setIcon("trash").onClick(() => this.deleteWorkspace(ws)));
				menu.showAtMouseEvent(e);
			};
		}

		const add = strip.createDiv({ cls: "zen-ws-btn zen-ws-add" });
		add.setAttr("aria-label", "New workspace");
		setIcon(add, "plus");
		add.onclick = () => this.createWorkspace();
	}

	private registerCommands() {
		this.addCommand({ id: "switch", name: "Switch workspace…", callback: () => new WorkspaceSuggest(this.app, this).open() });
		this.addCommand({ id: "next", name: "Next workspace", callback: () => this.cycle(1) });
		this.addCommand({ id: "previous", name: "Previous workspace", callback: () => this.cycle(-1) });
		this.addCommand({ id: "new", name: "New workspace", callback: () => this.createWorkspace() });
		this.addCommand({
			id: "edit",
			name: "Edit current workspace (name / icon / theme)",
			callback: () => { const ws = this.current(); if (ws) this.editWorkspace(ws); },
		});
		this.addCommand({
			id: "delete",
			name: "Delete current workspace",
			callback: () => { const ws = this.current(); if (ws) this.deleteWorkspace(ws); },
		});
		this.addCommand({
			id: "move-tab",
			name: "Move current tab to workspace…",
			callback: () => new WorkspaceSuggest(this.app, this, (ws) => this.moveActiveTabTo(ws)).open(),
		});
		this.addCommand({
			id: "backup-now",
			name: "Back up workspaces now",
			callback: async () => { this.captureCurrent(); await this.backup("manual"); new Notice("Workspaces backed up."); },
		});
		this.addCommand({
			id: "restore",
			name: "Restore workspaces from backup…",
			callback: async () => {
				const files = await this.listBackups();
				if (files.length === 0) { new Notice("No backups yet."); return; }
				new BackupSuggest(this.app, files, (f) => this.restoreBackup(f)).open();
			},
		});
		this.addCommand({
			id: "set-default-theme",
			name: "Use current Obsidian theme as the default for workspaces",
			callback: async () => {
				this.data.defaultAppearance = this.readAppearance();
				await this.persist();
				new Notice(`Default theme set to "${this.data.defaultAppearance.theme || "Default"}".`);
			},
		});
		for (let n = 1; n <= 9; n++) {
			this.addCommand({
				id: `switch-${n}`,
				name: `Switch to workspace ${n}`,
				callback: () => { const ws = this.data.workspaces[n - 1]; if (ws) this.switchTo(ws.id); },
			});
		}
	}
}

// ---------- helpers ----------

/** A main-area layout with a single empty tab. */
function emptyMain(): { main: any; active: string } {
	const leafId = rid();
	return {
		main: {
			id: rid(),
			type: "split",
			direction: "vertical",
			children: [
				{ id: rid(), type: "tabs", children: [{ id: leafId, type: "leaf", state: { type: "empty", state: {} } }] },
			],
		},
		active: leafId,
	};
}

function findFirstTabs(node: any): any | null {
	if (!node) return null;
	if (node.type === "tabs") return node;
	for (const c of node.children ?? []) {
		const f = findFirstTabs(c);
		if (f) return f;
	}
	return null;
}

function timestamp(): string {
	const d = new Date();
	const p = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

function hexToHsl(hex: string): [number, number, number] | null {
	const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!m) return null;
	const n = parseInt(m[1], 16);
	const r = ((n >> 16) & 255) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
	const max = Math.max(r, g, b), min = Math.min(r, g, b);
	const l = (max + min) / 2;
	let h = 0, s = 0;
	if (max !== min) {
		const d = max - min;
		s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
		h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
		h *= 60;
	}
	return [Math.round(h), Math.round(s * 100), Math.round(l * 100)];
}

function renderIcon(el: HTMLElement, ws: Workspace) {
	if (ws.icon) {
		setIcon(el, ws.icon);
		if (el.querySelector("svg")) return;
		el.setText(ws.icon);
		return;
	}
	const initials = ws.name.trim().split(/\s+/).map((p) => p[0]).join("").slice(0, 2).toUpperCase();
	el.setText(initials || "?");
}

class WorkspaceSuggest extends SuggestModal<Workspace> {
	constructor(app: App, private plugin: ZenWorkspaces, private onPick?: (ws: Workspace) => void) {
		super(app);
		this.setPlaceholder(onPick ? "Move tab to workspace…" : "Switch to workspace…");
	}
	getSuggestions(q: string) {
		const s = q.toLowerCase();
		return this.plugin.data.workspaces.filter((w) => w.name.toLowerCase().includes(s));
	}
	renderSuggestion(ws: Workspace, el: HTMLElement) {
		const isActive = ws.id === this.plugin.data.activeId;
		el.setText(ws.name + (isActive ? "  (current)" : ""));
	}
	onChooseSuggestion(ws: Workspace) {
		if (this.onPick) this.onPick(ws);
		else this.plugin.switchTo(ws.id);
	}
}

class BackupSuggest extends SuggestModal<string> {
	constructor(app: App, private files: string[], private onPick: (f: string) => void) {
		super(app);
		this.setPlaceholder("Pick a backup to restore (your current state is backed up first)…");
	}
	getSuggestions(q: string) {
		return this.files.filter((f) => f.toLowerCase().includes(q.toLowerCase()));
	}
	renderSuggestion(f: string, el: HTMLElement) {
		// "2026-11-30_14-05-33_auto.json" → "2026-11-30 14:05:33 · auto"
		const m = /(\d{4}-\d\d-\d\d)_(\d\d)-(\d\d)-(\d\d)_(.+)\.json$/.exec(f);
		el.setText(m ? `${m[1]} ${m[2]}:${m[3]}:${m[4]} · ${m[5]}` : f.split("/").pop()!);
	}
	onChooseSuggestion(f: string) {
		this.onPick(f);
	}
}

interface WorkspaceForm {
	name: string;
	icon: string;
	appearance: Appearance;
}

const KEEP = "__default__";

function promptWorkspace(plugin: ZenWorkspaces, title: string, init: WorkspaceForm): Promise<WorkspaceForm | null> {
	return new Promise((resolve) => {
		const app = plugin.app;
		let { name, icon } = init;
		const ap: Appearance = { ...init.appearance };
		const modal = new Modal(app);
		let done = false;
		const submit = () => {
			if (!name.trim()) { new Notice("Name can't be empty."); return; }
			done = true;
			const clean: Appearance = {};
			if (ap.theme !== undefined) clean.theme = ap.theme;
			if (ap.mode) clean.mode = ap.mode;
			if (ap.accent) clean.accent = ap.accent;
			resolve({ name: name.trim(), icon: icon.trim(), appearance: clean });
			modal.close();
		};
		const onEnter = (el: HTMLInputElement) => el.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });

		modal.titleEl.setText(title);
		new Setting(modal.contentEl).setName("Name").addText((t) => {
			t.setValue(name).onChange((v) => (name = v));
			onEnter(t.inputEl);
			setTimeout(() => t.inputEl.focus(), 0);
		});
		new Setting(modal.contentEl)
			.setName("Icon")
			.setDesc("Optional. A Lucide icon name (e.g. briefcase, book, flask-conical) or an emoji.")
			.addText((t) => {
				t.setValue(icon).onChange((v) => (icon = v));
				onEnter(t.inputEl);
			});

		const def = plugin.data.defaultAppearance;
		new Setting(modal.contentEl)
			.setName("Theme")
			.setDesc("Switches when you enter this workspace.")
			.addDropdown((d) => {
				d.addOption(KEEP, `Use default (${def?.theme || "Default"})`);
				d.addOption("", "Obsidian default");
				for (const t of plugin.installedThemes()) d.addOption(t, t);
				d.setValue(ap.theme === undefined ? KEEP : ap.theme);
				d.onChange((v) => (ap.theme = v === KEEP ? undefined : v));
			});
		new Setting(modal.contentEl).setName("Light / dark").addDropdown((d) => {
			d.addOption("", `Use default (${def?.mode === "moonstone" ? "light" : "dark"})`);
			d.addOption("obsidian", "Dark");
			d.addOption("moonstone", "Light");
			d.setValue(ap.mode ?? "");
			d.onChange((v) => (ap.mode = v || undefined));
		});
		const accent = new Setting(modal.contentEl).setName("Accent color");
		const setDesc = () => accent.setDesc(ap.accent ? ap.accent : "Using the theme's accent.");
		setDesc();
		accent
			.addColorPicker((c) => {
				c.setValue(ap.accent || "#7c3aed");
				c.onChange((v) => { ap.accent = v; setDesc(); });
			})
			.addExtraButton((b) =>
				b.setIcon("rotate-ccw").setTooltip("Use theme accent").onClick(() => { ap.accent = undefined; setDesc(); })
			);

		new Setting(modal.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
		modal.onClose = () => { if (!done) resolve(null); };
		modal.open();
	});
}
