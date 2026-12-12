import {
    applyRefresh,
    buildLidIndex,
    classifyActorItems,
    collectNeededPackDocs,
    isRefreshableActor,
    prefetchPackDocs
} from "./refresh-core.js";
import { loadLcpFile } from "./refresh-lcp-file.js";
import { getModuleSetting, setModuleSetting } from "../utils.js";
import { NpciDialog } from "../npci-dialog.js";
import { renderNpciTemplateSync } from "../npci-templates.js";

const STATUS_LABELS = {
    synced: "Synced",
    modified: "Modified",
    unlinked: "Unlinked",
    missing: "Missing"
};

const ACTIONABLE = new Set(["modified", "unlinked"]);
const TOTAL_SUFFIXES = { modified: "", unlinked: "", synced: "", missing: " miss" };
const ACTOR_SUFFIXES = { modified: " mod", unlinked: " unl", synced: " ok", missing: " missing" };

class RefreshProgressDialog
{
    constructor()
    {
        this.dialog = null;
        this.label = "Working...";
        this.current = 0;
        this.total = 0;
    }

    open(initialLabel = "Working...")
    {
        this.label = initialLabel;
        this.dialog = new NpciDialog({
            title: "Refresh: scanning",
            content: this.#html(),
            buttons: {},
            close: () => {}
        }, {
            width: 420,
            height: "auto",
            classes: ["lancer-refresh-progress-dialog", "lancer-dialog-base", "lancer-no-title"]
        });
        this.dialog.render(true);
    }

    update(current, total, label)
    {
        this.current = current;
        this.total = total;
        if (label)
            this.label = label;
        const root = this.dialog?.element;
        if (!root)
            return;
        const percent = total ? Math.round((current / total) * 100) : 0;
        const labelEl = root.querySelector(".refresh-progress-label");
        const fill = root.querySelector(".refresh-progress-fill");
        const counts = root.querySelector(".refresh-progress-counts");
        if (labelEl)
            labelEl.textContent = this.label;
        if (fill)
            fill.style.width = percent + "%";
        if (counts)
            counts.textContent = `${current} / ${total}`;
    }

    close()
    {
        try { this.dialog?.close({ force: true }); }
        catch
        {
            // dialog already gone
        }
        this.dialog = null;
    }

    #html()
    {
        return renderNpciTemplateSync("refresh/progress.html", { label: this.label, current: this.current, total: this.total });
    }
}

// yield so the progress dialog can repaint
async function tick() { return new Promise(resolve => setTimeout(resolve, 0)); }

class RefreshPackPicker
{
    static SETTING_ITEM = "refreshItemPacks";
    static SETTING_ACTOR = "refreshActorPacks";
    static SETTING_FOLDERS = "refreshFolders";
    static NOFOLDER_ID = "__nofolder__";

    static show(mode)
    {
        return new Promise(resolve =>
        {
            const itemPacks = game.packs.filter(pack => pack.metadata.type === "Item");
            const actorPacks = mode === "all"
                ? game.packs.filter(pack => pack.metadata.type === "Actor")
                : [];

            const savedItem = getModuleSetting(this.SETTING_ITEM) || [];
            const savedActor = getModuleSetting(this.SETTING_ACTOR) || [];
            const savedFolders = mode === "all"
                ? (getModuleSetting(this.SETTING_FOLDERS) || [])
                : [];
            const itemSelected = new Set(savedItem.length ? savedItem : itemPacks.map(pack => pack.collection));
            const actorSelected = new Set(savedActor);
            const folderSelected = new Set(savedFolders);

            const packRow = (pack, selected) => ({
                collection: pack.collection,
                label: pack.metadata.label,
                source: pack.metadata.packageName || pack.metadata.system || "",
                checked: selected
            });

            const actorFolders = mode === "all"
                ? game.folders.filter(folder => folder.type === "Actor")
                : [];
            const folderTree = [];
            const visit = (folder, depth) =>
            {
                folderTree.push({ folder, depth });
                actorFolders
                    .filter(child => child.folder?.id === folder.id)
                    .sort((childA, childB) => childA.name.localeCompare(childB.name))
                    .forEach(child => visit(child, depth + 1));
            };
            actorFolders
                .filter(folder => !folder.folder)
                .sort((folderA, folderB) => folderA.name.localeCompare(folderB.name))
                .forEach(folder => visit(folder, 0));

            const countActorsInFolder = folderId =>
            {
                if (folderId === RefreshPackPicker.NOFOLDER_ID)
                {
                    return game.actors.filter(actor => isRefreshableActor(actor) && !actor.folder).length;
                }
                return game.actors.filter(actor => isRefreshableActor(actor) && actor.folder?.id === folderId).length;
            };

            const folderRows = folderTree
                .map(({ folder, depth }) => ({ folder, depth, count: countActorsInFolder(folder.id) }))
                .filter(({ count }) => count > 0)
                .map(({ folder, depth, count }) => ({ id: folder.id, name: folder.name, padding: 4 + depth * 14, count, checked: folderSelected.has(folder.id) }));

            const noFolderCount = mode === "all" ? countActorsInFolder(RefreshPackPicker.NOFOLDER_ID) : 0;

            const content = renderNpciTemplateSync("refresh/picker.html", {
                all: mode === "all",
                itemRows: itemPacks.map(pack => packRow(pack, itemSelected.has(pack.collection))),
                folderRows,
                noFolder: noFolderCount > 0 ? { id: RefreshPackPicker.NOFOLDER_ID, count: noFolderCount, checked: folderSelected.has(RefreshPackPicker.NOFOLDER_ID) } : null,
                hasWorld: folderTree.length > 0 || noFolderCount > 0,
                actorRows: actorPacks.map(pack => packRow(pack, actorSelected.has(pack.collection)))
            });

            let lcpLids = null;
            let lcpLabel = null;

            let resolved = false;
            const dialog = new NpciDialog({
                title: "Refresh: select compendiums",
                content,
                buttons: {
                    confirm: {
                        icon: '<i class="fas fa-check"></i>',
                        label: "Continue",
                        callback: html =>
                        {
                            const root = html instanceof HTMLElement ? html : html[0];
                            const itemCollections = Array.from(root.querySelectorAll('[data-kind="item"] input[type="checkbox"]:checked'))
                                .filter(input => input.dataset.collection)
                                .map(input => input.dataset.collection);
                            let actorCollections = [];
                            let folderIds = [];
                            if (mode === "all")
                            {
                                const checked = Array.from(root.querySelectorAll('[data-kind="actor"] input[type="checkbox"]:checked'));
                                actorCollections = checked.filter(input => input.dataset.collection).map(input => input.dataset.collection);
                                folderIds = checked.filter(input => input.dataset.folder).map(input => input.dataset.folder);
                            }
                            setModuleSetting(RefreshPackPicker.SETTING_ITEM, itemCollections);
                            if (mode === "all")
                            {
                                setModuleSetting(RefreshPackPicker.SETTING_ACTOR, actorCollections);
                                setModuleSetting(RefreshPackPicker.SETTING_FOLDERS, folderIds);
                            }
                            resolved = true;
                            resolve({
                                itemPacks: itemPacks.filter(pack => itemCollections.includes(pack.collection)),
                                actorPacks: actorPacks.filter(pack => actorCollections.includes(pack.collection)),
                                folderIds,
                                lcpLids,
                                lcpLabel
                            });
                        }
                    },
                    cancel: {
                        icon: '<i class="fas fa-times"></i>',
                        label: "Cancel",
                        callback: () => { resolved = true; resolve(null); }
                    }
                },
                default: "confirm",
                render: wirePicker,
                close: () =>
                {
                    if (!resolved)
                        resolve(null);
                }
            }, {
                width: mode === "all" ? 880 : 560,
                height: "auto",
                resizable: true,
                classes: ["lancer-refresh-pack-dialog", "lancer-dialog-base", "lancer-no-title"]
            });

            dialog.render(true);

            function wirePicker(html)
            {
                const root = html instanceof HTMLElement ? html : html[0];
                root.querySelectorAll('[data-bulk]').forEach(btn =>
                {
                    btn.addEventListener("click", ev =>
                    {
                        ev.preventDefault();
                        const section = btn.closest('.refresh-pack-section');
                        const checked = btn.dataset.bulk === "all";
                        section.querySelectorAll('input[type="checkbox"]').forEach(checkbox => { checkbox.checked = checked; });
                    });
                });

                const fileInput = root.querySelector(".refresh-lcp-input");
                const status = root.querySelector(".refresh-lcp-status");
                const setStatus = (msg, ok) =>
                {
                    status.textContent = msg;
                    status.classList.toggle("refresh-lcp-status-ok", !!ok);
                };
                root.querySelector('[data-act="lcp-pick"]')?.addEventListener("click", ev =>
                {
                    ev.preventDefault();
                    fileInput?.click();
                });
                fileInput?.addEventListener("change", async ev =>
                {
                    const file = ev.target.files?.[0];
                    if (!file)
                        return;
                    setStatus(`Loading ${file.name}...`, false);
                    try
                    {
                        const result = await loadLcpFile(file);
                        if (!result.lids.size)
                        {
                            lcpLids = null;
                            lcpLabel = null;
                            setStatus(`No LIDs found in ${file.name}.`, false);
                            return;
                        }
                        lcpLids = result.lids;
                        lcpLabel = result.name + (result.version ? ` v${result.version}` : "");
                        setStatus(`Loaded "${lcpLabel}" - ${result.count} LID(s)`, true);
                    }
                    catch (err)
                    {
                        console.error("lancer-npc-import | refresh | LCP load failed", err);
                        lcpLids = null;
                        lcpLabel = null;
                        setStatus(`Failed: ${err.message}`, false);
                    }
                });
                root.querySelector('[data-act="lcp-clear"]')?.addEventListener("click", ev =>
                {
                    ev.preventDefault();
                    if (fileInput)
                        fileInput.value = "";
                    lcpLids = null;
                    lcpLabel = null;
                    setStatus("No LCP file loaded - scan covers every selected compendium item.", false);
                });
            }
        });
    }
}

export class RefreshItemsDialog
{
    constructor(targets)
    {
        this.targets = targets;
        this.dialog = null;
    }

    static async forActor(actor)
    {
        if (!isRefreshableActor(actor))
        {
            ui.notifications.warn("This actor type is not supported by refresh.");
            return null;
        }
        const picked = await RefreshPackPicker.show("actor");
        if (!picked)
            return null;
        if (!picked.itemPacks.length)
        {
            ui.notifications.warn("Refresh: pick at least one item compendium - that's where the up-to-date item versions come from.");
            return null;
        }

        const progress = new RefreshProgressDialog();
        progress.open("Indexing item compendiums...");
        await tick();
        try
        {
            const lidIndex = await buildLidIndex(progress, picked.itemPacks);
            const needed = collectNeededPackDocs([actor], lidIndex, picked.lcpLids);
            const cache = await prefetchPackDocs(needed, progress);
            progress.update(0, 1, `Comparing items: ${actor.name}`);
            await tick();
            const items = await classifyActorItems(actor, lidIndex, cache, picked.lcpLids);
            const locked = actor.pack ? !!game.packs.get(actor.pack)?.locked : false;
            return new RefreshItemsDialog([{ actor, items, locked }]);
        }
        finally
        {
            progress.close();
        }
    }

    static async forAllActors()
    {
        const picked = await RefreshPackPicker.show("all");
        if (!picked)
            return null;
        if (!picked.itemPacks.length)
        {
            ui.notifications.warn("Refresh: pick at least one item compendium - that's where the up-to-date item versions come from.");
            return null;
        }
        if (!picked.folderIds.length && !picked.actorPacks.length)
        {
            ui.notifications.warn("Refresh: no actor source selected.");
            return null;
        }

        const progress = new RefreshProgressDialog();
        progress.open("Indexing item compendiums...");
        await tick();
        try
        {
            const lidIndex = await buildLidIndex(progress, picked.itemPacks);

            const folderSet = new Set(picked.folderIds);
            const includeNoFolder = folderSet.has(RefreshPackPicker.NOFOLDER_ID);
            const worldActors = game.actors.filter(actor =>
            {
                if (!isRefreshableActor(actor))
                    return false;
                if (!actor.folder)
                    return includeNoFolder;
                return folderSet.has(actor.folder.id);
            });
            const actorPacks = picked.actorPacks;

            const allActors = [];
            for (const actor of worldActors)
                allActors.push({ actor, locked: false });

            for (let packIndex = 0; packIndex < actorPacks.length; packIndex++)
            {
                const pack = actorPacks[packIndex];
                progress.update(packIndex, actorPacks.length, `Loading pack: ${pack.metadata.label}`);
                await tick();
                let packActors;
                try
                {
                    packActors = await pack.getDocuments();
                }
                catch (err)
                {
                    console.warn(`lancer-npc-import | refresh | failed to load actors from ${pack.collection}`, err);
                    continue;
                }
                for (const actor of packActors)
                {
                    if (isRefreshableActor(actor))
                        allActors.push({ actor, locked: !!pack.locked });
                }
            }

            const actors = allActors.map(entry => entry.actor);
            const needed = collectNeededPackDocs(actors, lidIndex, picked.lcpLids);
            const cache = await prefetchPackDocs(needed, progress);

            const targets = [];
            const total = allActors.length;
            for (let i = 0; i < total; i++)
            {
                const { actor, locked } = allActors[i];
                if (i % 25 === 0)
                {
                    progress.update(i, total, `Comparing actors: ${i}/${total}`);
                    await tick();
                }
                const items = await classifyActorItems(actor, lidIndex, cache, picked.lcpLids);
                if (items.some(classifiedItem => ACTIONABLE.has(classifiedItem.status)))
                {
                    targets.push({ actor, items, locked });
                }
            }

            progress.update(total, total, "Done");
            return new RefreshItemsDialog(targets);
        }
        finally
        {
            progress.close();
        }
    }

    render(force = true)
    {
        if (!this.targets.length)
        {
            ui.notifications.info("Refresh: no items differ from their compendium versions.");
            return;
        }

        const titleText = this.targets.length === 1
            ? `Refresh items: ${this.targets[0].actor.name}`
            : `Refresh actors (${this.targets.length})`;

        this.dialog = new NpciDialog({
            title: titleText,
            content: this.#renderContent(),
            buttons: {
                apply: {
                    icon: '<i class="fas fa-sync"></i>',
                    label: "Apply selected",
                    callback: html => this.#apply(html)
                },
                cancel: {
                    icon: '<i class="fas fa-times"></i>',
                    label: "Cancel"
                }
            },
            default: "apply",
            render: html => this.#wireToolbar(html)
        }, {
            width: 800,
            height: 700,
            resizable: true,
            classes: ["lancer-refresh-dialog", "lancer-dialog-base", "lancer-no-title"]
        });
        this.dialog.render(force);
    }

    #wireToolbar(html)
    {
        const root = html instanceof HTMLElement ? html : html[0];
        if (!root)
            return;

        const search = root.querySelector(".refresh-search");
        if (search)
        {
            search.addEventListener("input", () => this.#applyFilter(root, search.value));
        }

        root.addEventListener("click", ev =>
        {
            const target = ev.target.closest('[data-act]');
            if (!target)
                return;
            const act = target.dataset.act;
            if (act === "toggle-row")
            {
                ev.preventDefault();
                const row = target.closest(".refresh-row");
                if (!row)
                    return;
                if (row.querySelector(".refresh-row-body"))
                {
                    setRowExpanded(row, row.dataset.expanded !== "1");
                }
            }
            else if (act === "toggle-section")
            {
                if (ev.target.closest("input, button, .npc-status-badge"))
                    return;
                ev.preventDefault();
                const section = target.closest(".refresh-actor-section");
                if (section)
                    setSectionExpanded(section, section.dataset.expanded !== "1");
            }
        });

        const handleClick = (sel, fn) =>
        {
            const btn = root.querySelector(sel);
            if (btn)
                btn.addEventListener("click", ev => { ev.preventDefault(); fn(root); });
        };

        handleClick('[data-act="expand-all"]', rootEl =>
        {
            rootEl.querySelectorAll(".refresh-actor-section").forEach(section => setSectionExpanded(section, true));
            rootEl.querySelectorAll(".refresh-row").forEach(row => setRowExpanded(row, true));
        });
        handleClick('[data-act="collapse-all"]', rootEl =>
        {
            rootEl.querySelectorAll(".refresh-row").forEach(row => setRowExpanded(row, false));
        });
        handleClick('[data-act="check-all"]', rootEl =>
        {
            rootEl.querySelectorAll(".refresh-row").forEach(row =>
            {
                if (row.style.display === "none")
                    return;
                if (row.dataset.status !== "modified")
                    return;
                const checkbox = row.querySelector("input.refresh-row-cb");
                if (checkbox)
                    checkbox.checked = true;
            });
        });
        handleClick('[data-act="uncheck-all"]', rootEl =>
        {
            rootEl.querySelectorAll(".refresh-row").forEach(row =>
            {
                if (row.style.display === "none")
                    return;
                const checkbox = row.querySelector("input.refresh-row-cb");
                if (checkbox)
                    checkbox.checked = false;
            });
        });
    }

    #applyFilter(root, rawQuery)
    {
        const query = (rawQuery || "").trim().toLowerCase();
        root.querySelectorAll(".refresh-actor-section").forEach(section =>
        {
            const actorName = section.querySelector(".refresh-actor-name")?.textContent?.toLowerCase() || "";
            const actorMatches = !query || actorName.includes(query);
            let itemMatches = 0;
            section.querySelectorAll(".refresh-row").forEach(row =>
            {
                const name = row.querySelector(".refresh-row-name")?.textContent?.toLowerCase() || "";
                const show = !query || actorMatches || name.includes(query);
                row.style.display = show ? "" : "none";
                if (show && query && !actorMatches)
                    itemMatches++;
            });
            const sectionVisible = !query || actorMatches || itemMatches > 0;
            section.style.display = sectionVisible ? "" : "none";
            if (query && sectionVisible)
                setSectionExpanded(section, true);
        });
    }

    #renderContent()
    {
        return renderNpciTemplateSync("refresh/main.html", {
            totals: countParts(this.targets.flatMap(target => target.items), TOTAL_SUFFIXES),
            targets: this.targets.map((target, targetIndex) => ({
                name: target.actor.name,
                locked: target.locked,
                counts: countParts(target.items, ACTOR_SUFFIXES),
                rows: target.items.map(entry => rowView(entry, targetIndex, target.locked))
            }))
        });
    }

    async #apply(html)
    {
        const root = html instanceof HTMLElement ? html : html[0];
        const overall = { updated: 0, replaced: [], failed: [], actorsTouched: 0 };

        for (let targetIndex = 0; targetIndex < this.targets.length; targetIndex++)
        {
            const target = this.targets[targetIndex];
            if (target.locked)
                continue;
            const selections = [];
            for (let rowIndex = 0; rowIndex < target.items.length; rowIndex++)
            {
                const entry = target.items[rowIndex];
                if (!ACTIONABLE.has(entry.status))
                    continue;
                const checkbox = root.querySelector(`input.refresh-row-cb[data-target="${targetIndex}"][data-row="${rowIndex}"]`);
                if (!checkbox?.checked)
                    continue;
                selections.push({
                    actorItem: entry.actorItem,
                    packDoc: entry.packDoc,
                    action: entry.status === "unlinked" ? "replace" : "update"
                });
            }
            if (!selections.length)
                continue;
            const result = await applyRefresh(target.actor, selections);
            overall.updated += result.updated;
            overall.replaced.push(...result.replaced);
            overall.failed.push(...result.failed);
            overall.actorsTouched++;
        }

        const parts = [];
        if (overall.updated)
            parts.push(`${overall.updated} updated`);
        if (overall.replaced.length)
            parts.push(`${overall.replaced.length} replaced`);
        if (overall.failed.length)
            parts.push(`${overall.failed.length} failed`);
        const msg = parts.length
            ? `Refresh on ${overall.actorsTouched} actor(s): ${parts.join(", ")}`
            : "Refresh: nothing to do";
        if (overall.failed.length)
            ui.notifications.warn(msg); else
            ui.notifications.info(msg);

        if (overall.replaced.length)
        {
            console.log("lancer-npc-import | refresh | replaced items (oldId -> newId):", overall.replaced);
        }
    }
}

function setRowExpanded(row, expanded)
{
    row.dataset.expanded = expanded ? "1" : "0";
    const body = row.querySelector(".refresh-row-body");
    if (body)
        body.hidden = !expanded;
    const toggle = row.querySelector(".refresh-row-toggle");
    if (toggle && body)
        toggle.textContent = expanded ? "▼" : "▶";
}

function setSectionExpanded(section, expanded)
{
    section.dataset.expanded = expanded ? "1" : "0";
    const body = section.querySelector(".refresh-actor-body");
    if (body)
        body.hidden = !expanded;
    const toggle = section.querySelector(".refresh-actor-toggle");
    if (toggle)
        toggle.textContent = expanded ? "▼" : "▶";
}


function valueView(value)
{
    if (value === undefined)
        return { kind: "missing" };
    if (value === null)
        return { kind: "code", text: "null" };
    const str = typeof value === "string" ? value : JSON.stringify(value);
    if (str.length > 80)
        return { kind: "trunc", title: str, text: str.slice(0, 80) };
    return { kind: "code", text: str };
}

function countParts(items, suffixes)
{
    const counts = { modified: 0, unlinked: 0, synced: 0, missing: 0 };
    for (const item of items)
        if (counts[item.status] !== undefined)
            counts[item.status]++;
    return Object.entries(counts)
        .filter(([, count]) => count)
        .map(([status, count]) => ({ cls: status === "missing" ? "refresh-count-missing" : `npc-status-badge ${status}`, text: `${count}${suffixes[status]}` }));
}

function rowView(entry, targetIndex, locked)
{
    const diff = (entry.diff ?? []).map(diffEntry => ({ path: diffEntry.path, actor: valueView(diffEntry.actor), pack: valueView(diffEntry.pack) }));
    const unlinked = entry.status === "unlinked";
    const missing = entry.status === "missing";
    return {
        status: entry.status,
        label: STATUS_LABELS[entry.status] || entry.status,
        checkable: ACTIONABLE.has(entry.status) && !locked,
        targetIndex,
        expanded: entry.status !== "synced",
        hasBody: diff.length > 0 || unlinked || missing,
        diff,
        unlinked,
        missing,
        lid: entry.lid || "",
        name: entry.actorItem.name,
        type: entry.actorItem.type
    };
}
