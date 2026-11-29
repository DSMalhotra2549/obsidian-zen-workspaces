import { App, Menu, Modal, Notice, Plugin, Setting, SuggestModal, debounce, setIcon } from "obsidian";

interface Workspace {
	id: string;
	name: string;
	/** Lucide icon name (e.g. "briefcase") or any short text/emoji. Empty = initials. */
	icon: string;
	/** Serialized main-area layout (from workspace.getLayout().main). null = never opened yet. */
	main: any | null;
	active: string | null;
}

interface PluginData {
	workspaces: Workspace[];
	activeId: string | null;
}

const DEFAULT_DATA: PluginData = { workspaces: [], activeId: null };

const rid = () => Math.random().toString(36).slice(2, 10);

export default class ZenWorkspaces extends Plugin {
	data!: PluginData;
	private switching = false;
	private stripEl: HTMLElement | null = null;
	private statusEl!: HTMLElement;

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
			if (this.data.workspaces.length === 0) {
				const ws = this.makeWorkspace("Main");
				this.data.workspaces.push(ws);
				this.data.activeId = ws.id;
				this.captureCurrent();
				await this.persist();
			}
			if (!this.current()) this.data.activeId = this.data.workspaces[0].id;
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
		const res = await promptWorkspace(this.app, "New workspace", "", "");
		if (!res) return;
		const ws = this.makeWorkspace(res.name, res.icon);
		this.data.workspaces.push(ws);
		await this.persist();
		this.render();
		if (switchToIt) await this.switchTo(ws.id);
	}

	async editWorkspace(ws: Workspace) {
		const res = await promptWorkspace(this.app, "Edit workspace", ws.name, ws.icon);
		if (!res) return;
		ws.name = res.name;
		ws.icon = res.icon;
		await this.persist();
		this.render();
	}

	async deleteWorkspace(ws: Workspace) {
		if (this.data.workspaces.length < 2) {
			new Notice("Can't delete the only workspace.");
			return;
		}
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
				menu.addItem((i) => i.setTitle("Edit name / icon").setIcon("pencil").onClick(() => this.editWorkspace(ws)));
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
			name: "Rename current workspace",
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

function promptWorkspace(app: App, title: string, name: string, icon: string): Promise<{ name: string; icon: string } | null> {
	return new Promise((resolve) => {
		const modal = new Modal(app);
		let done = false;
		const submit = () => {
			if (!name.trim()) { new Notice("Name can't be empty."); return; }
			done = true;
			resolve({ name: name.trim(), icon: icon.trim() });
			modal.close();
		};
		modal.titleEl.setText(title);
		new Setting(modal.contentEl).setName("Name").addText((t) => {
			t.setValue(name).onChange((v) => (name = v));
			t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
			setTimeout(() => t.inputEl.focus(), 0);
		});
		new Setting(modal.contentEl)
			.setName("Icon")
			.setDesc("Optional. A Lucide icon name (e.g. briefcase, book, flask-conical) or an emoji.")
			.addText((t) => {
				t.setValue(icon).onChange((v) => (icon = v));
				t.inputEl.addEventListener("keydown", (e) => { if (e.key === "Enter") submit(); });
			});
		new Setting(modal.contentEl).addButton((b) => b.setButtonText("Save").setCta().onClick(submit));
		modal.onClose = () => { if (!done) resolve(null); };
		modal.open();
	});
}
