import { translateV3LcpBlob, getLancerApi } from "./v3-lcp-shim.js";
import { MODULE_ID } from "./utils.js";
import { renderNpciTemplate } from "./npci-templates.js";

const { ApplicationV2 } = foundry.applications.api;

async function parsePackOnly(file)
{
    let blob = file;
    const translated = await translateV3LcpBlob(file);
    if (!translated.summary?.alreadyV2 && translated.blob)
        blob = translated.blob;
    const arrayBuf = await blob.arrayBuffer();
    const { parseContentPack } = await getLancerApi();
    const pack = await parseContentPack(arrayBuf);
    return { manifest: pack.manifest, packId: pack.id, buckets: pack.data };
}

async function simulateImport(file)
{
    let blob = file;
    const translated = await translateV3LcpBlob(file);
    if (!translated.summary?.alreadyV2 && translated.blob)
        blob = translated.blob;
    const arrayBuf = await blob.arrayBuffer();
    const { parseContentPack, importCP } = await getLancerApi();
    const pack = await parseContentPack(arrayBuf);

    const captured = {};
    const captureInto = (arr) =>
    {
        for (const doc of arr)
        {
            const type = doc.type ?? "unknown";
            (captured[type] ??= []).push(doc);
        }
    };

    const ItemCls = CONFIG.Item.documentClass;
    const ActorCls = CONFIG.Actor.documentClass;
    const orig = {
        itemCreate: ItemCls.createDocuments,
        itemUpdate: ItemCls.updateDocuments,
        actorCreate: ActorCls.createDocuments,
        actorUpdate: ActorCls.updateDocuments,
        folderCreate: Folder.create,
        settingsSet: game.settings.set.bind(game.settings)
    };

    ItemCls.createDocuments = async function (data)
    {
        captureInto(data ?? []);
        return (data ?? []).map(doc => ({ id: doc._id ?? foundry.utils.randomID(), ...doc }));
    };
    ItemCls.updateDocuments = async function (data)
    {
        captureInto(data ?? []);
        return data ?? [];
    };
    const stubActor = (doc) =>
    {
        const id = doc._id ?? foundry.utils.randomID();
        return {
            id,
            ...doc,
            items: [],
            npcClassSwapPromises: [],
            removeClassFeatures: async () => {},
            deleteEmbeddedDocuments: async () => [],
            quickOwn: async () => null
        };
    };
    ActorCls.createDocuments = async function (data)
    {
        captureInto(data ?? []);
        return (data ?? []).map(stubActor);
    };
    ActorCls.updateDocuments = async function (data)
    {
        captureInto(data ?? []);
        return (data ?? []).map(stubActor);
    };
    Folder.create = async function (data)
    {
        return { id: foundry.utils.randomID(), getFlag: () => null, ...data };
    };
    game.settings.set = async function (scope, key, value)
    {
        if (scope === game.system.id && typeof key === "string" && key.includes("tag_config"))
            return value;
        return orig.settingsSet(scope, key, value);
    };

    try
    {
        await importCP(pack);
    }
    finally
    {
        ItemCls.createDocuments = orig.itemCreate;
        ItemCls.updateDocuments = orig.itemUpdate;
        ActorCls.createDocuments = orig.actorCreate;
        ActorCls.updateDocuments = orig.actorUpdate;
        Folder.create = orig.folderCreate;
        game.settings.set = orig.settingsSet;
    }

    return { manifest: pack.manifest, packId: pack.id, buckets: captured };
}

async function loadLcpAsBuckets(file, mode)
{
    return mode === "simulated" ? simulateImport(file) : parsePackOnly(file);
}

function indexBucket(arr)
{
    const map = new Map();
    let unkeyed = 0;
    for (const item of arr)
    {
        const key = item?.id ?? item?.lid ?? item?.system?.lid ?? null;
        if (key == null)
        {
            map.set(`__unkeyed_${unkeyed++}__`, item);
            continue;
        }
        if (map.has(key))
            map.set(`${key}#dup_${unkeyed++}`, item);
        else
            map.set(key, item);
    }
    return map;
}

function stableStringify(value)
{
    if (value === null || typeof value !== "object")
        return JSON.stringify(value);
    if (Array.isArray(value))
        return `[${value.map(stableStringify).join(",")}]`;
    const keys = Object.keys(value).sort();
    return `{${keys.map(key => JSON.stringify(key) + ":" + stableStringify(value[key])).join(",")}}`;
}

function _isPlainObj(value)
{
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

function fieldDiff(a, b, path = "", out = [])
{
    if (stableStringify(a) === stableStringify(b))
        return out;
    // Both sides plain objects: recurse so each leaf diff lands on its own line.
    if (_isPlainObj(a) && _isPlainObj(b))
    {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const key of keys)
        {
            const subPath = path ? `${path}.${key}` : key;
            fieldDiff(a[key], b[key], subPath, out);
        }
        return out;
    }
    // Both sides arrays of equal length: recurse per index. Different lengths or
    // mixed types fall through to leaf-level (whole array shown).
    if (Array.isArray(a) && Array.isArray(b) && a.length === b.length)
    {
        for (let i = 0; i < a.length; i++)
            fieldDiff(a[i], b[i], `${path}[${i}]`, out);
        return out;
    }
    out.push({ key: path, a, b });
    return out;
}

function diffBuckets(bucketsA, bucketsB)
{
    const allBuckets = new Set([...Object.keys(bucketsA ?? {}), ...Object.keys(bucketsB ?? {})]);
    const out = {};
    for (const bucket of allBuckets)
    {
        const entriesA = indexBucket(bucketsA?.[bucket] ?? []);
        const entriesB = indexBucket(bucketsB?.[bucket] ?? []);
        const added = [];
        const removed = [];
        const changed = [];
        const unchanged = [];
        for (const [key, item] of entriesB)
            if (!entriesA.has(key))
                added.push({ key, item });
        for (const [key, item] of entriesA)
            if (!entriesB.has(key))
                removed.push({ key, item });
        for (const [key, itemA] of entriesA)
        {
            if (!entriesB.has(key))
                continue;
            const itemB = entriesB.get(key);
            if (stableStringify(itemA) === stableStringify(itemB))
            {
                unchanged.push({ key, item: itemA });
                continue;
            }
            changed.push({ key, a: itemA, b: itemB, fields: fieldDiff(itemA, itemB) });
        }
        if (added.length || removed.length || changed.length || unchanged.length || entriesA.size || entriesB.size)
        {
            out[bucket] = {
                countA: entriesA.size,
                countB: entriesB.size,
                added,
                removed,
                changed,
                unchanged
            };
        }
    }
    return out;
}


function previewValue(value)
{
    if (value === undefined)
        return { missing: true };
    let str;
    try
    {
        str = JSON.stringify(value);
    }
    catch
    {
        str = String(value);
    }
    if (str == null)
        str = String(value);
    if (str.length > 200)
        str = str.slice(0, 200) + "…";
    return { text: str };
}

function statusHtml(text, error = false)
{
    return renderNpciTemplate("lcp-diff/status.html", { text, error });
}

function renderDiffHtml(manifestA, manifestB, diff, mode = "parsed")
{
    const totals = { added: 0, removed: 0, changed: 0, countA: 0, countB: 0 };
    for (const info of Object.values(diff))
    {
        totals.added += info.added.length;
        totals.removed += info.removed.length;
        totals.changed += info.changed.length;
        totals.countA += info.countA;
        totals.countB += info.countB;
    }

    const fullJson = (item) => JSON.stringify(item, null, 2);
    const entryRow = (kind, tag) => (entry) => ({ kind, tag, key: entry.key, name: entry.item?.name ?? "", json: fullJson(entry.item) });
    const buckets = Object.entries(diff).map(([bucket, info]) =>
    {
        const hasChanges = info.added.length || info.removed.length || info.changed.length;
        const unchangedCount = info.unchanged?.length ?? 0;
        const summary = `${bucket} (${info.countA} → ${info.countB}` +
            (hasChanges ? `, +${info.added.length} -${info.removed.length} ~${info.changed.length} =${unchangedCount}` : `, identical (=${unchangedCount})`) +
            `)`;
        const changed = info.changed.map(entry => ({
            changed: true,
            key: entry.key,
            name: entry.b?.name ?? entry.a?.name ?? "",
            count: entry.fields.length,
            one: entry.fields.length === 1,
            fields: entry.fields.slice(0, 12).map(field => ({ key: field.key, a: previewValue(field.a), b: previewValue(field.b) })),
            more: Math.max(0, entry.fields.length - 12),
            jsonA: fullJson(entry.a),
            jsonB: fullJson(entry.b)
        }));
        return {
            summary,
            open: !!hasChanges,
            rows: [...info.added.map(entryRow("add", "ADDED")), ...info.removed.map(entryRow("rem", "REMOVED")), ...changed, ...(info.unchanged ?? []).map(entryRow("unc", "UNCHANGED"))]
        };
    });

    return renderNpciTemplate("lcp-diff/results.html", {
        simulated: mode === "simulated",
        a: { name: manifestA?.name ?? "(no manifest)", version: manifestA?.version ?? "" },
        b: { name: manifestB?.name ?? "(no manifest)", version: manifestB?.version ?? "" },
        totals,
        buckets
    });
}

class LcpDebugDiffApp extends ApplicationV2
{
    static DEFAULT_OPTIONS = {
        id: "lcp-debug-diff",
        classes: ["lcp-debug-diff-app", "themed", "theme-light"],
        window: { title: "LCP Debug // Diff Two Imports", resizable: true },
        position: { width: 820, height: 640 }
    };

    constructor(...args)
    {
        super(...args);
        this._pickedA = null;
        this._pickedB = null;
        this._lastA = null;
        this._lastB = null;
        this._lastDiff = null;
    }

    async _renderFrame(options)
    {
        const frame = await super._renderFrame(options);
        frame.querySelector(".window-resize-handle")?.insertAdjacentHTML("beforeend", '<i class="fa-solid fa-left-right fa-rotate-by" inert></i>');
        return frame;
    }

    async _renderHTML()
    {
        return (await foundry.applications.handlebars.renderTemplate(`modules/${MODULE_ID}/templates/lcp-debug-diff.html`, {})).trim();
    }

    _replaceHTML(result, content)
    {
        content.innerHTML = result;
    }

    async _onRender(context, options)
    {
        await super._onRender(context, options);
        const root = this.element;
        if (!root || root.dataset.lcpDiffWired === "1")
            return;
        root.dataset.lcpDiffWired = "1";

        root.addEventListener("change", (event) =>
        {
            const target = event.target;
            if (!(target instanceof HTMLInputElement) || target.type !== "file")
                return;
            if (target.classList.contains("lcp-diff-a"))
                this._pickedA = target.files?.[0] ?? null;
            else if (target.classList.contains("lcp-diff-b"))
                this._pickedB = target.files?.[0] ?? null;
        });

        root.addEventListener("click", async (event) =>
        {
            const btn = event.target.closest("button");
            if (!btn || !root.contains(btn))
                return;
            event.preventDefault();
            event.stopPropagation();
            if (btn.classList.contains("lcp-diff-run-single"))
                await this._runCompareSingle();
            else if (btn.classList.contains("lcp-diff-run-sim"))
                await this._runCompare("simulated");
            else if (btn.classList.contains("lcp-diff-run"))
                await this._runCompare("parsed");
            else if (btn.classList.contains("lcp-diff-log"))
                this._logToConsole();
            else if (btn.classList.contains("lcp-diff-export"))
                this._exportBoth();
        });
    }

    _outEl()
    {
        return this.element?.querySelector(".lcp-diff-output");
    }

    async _runCompare(mode = "parsed")
    {
        const out = this._outEl();
        if (!out)
            return;
        if (!this._pickedA || !this._pickedB)
        {
            out.innerHTML = await statusHtml("Pick both files first.", true);
            return;
        }
        const label = mode === "simulated" ? "Simulating import (no compendium write)…" : "Translating + parsing…";
        out.innerHTML = await statusHtml(label);
        try
        {
            const resultA = await loadLcpAsBuckets(this._pickedA, mode);
            const resultB = await loadLcpAsBuckets(this._pickedB, mode);
            this._lastA = resultA;
            this._lastB = resultB;
            this._lastMode = mode;
            this._lastDiff = diffBuckets(resultA.buckets, resultB.buckets);
            out.innerHTML = await renderDiffHtml(resultA.manifest, resultB.manifest, this._lastDiff, mode);
            console.log(`lancer-npc-import | lcp-diff | result (${mode})`, { a: resultA, b: resultB, diff: this._lastDiff });
        }
        catch (e)
        {
            console.error("lancer-npc-import | lcp-diff | failed", e);
            out.innerHTML = await statusHtml(`Error: ${e.message ?? ""}`, true);
        }
    }

    async _runCompareSingle()
    {
        const out = this._outEl();
        if (!out)
            return;
        const file = this._pickedA ?? this._pickedB;
        if (!file)
        {
            out.innerHTML = await statusHtml("Pick at least one LCP (slot A) first.", true);
            return;
        }
        out.innerHTML = await statusHtml(`Parsing then simulating import on ${file.name}…`);
        try
        {
            const parsed = await parsePackOnly(file);
            const simulated = await simulateImport(file);
            this._lastA = parsed;
            this._lastB = simulated;
            this._lastMode = "single";
            this._lastDiff = diffBuckets(parsed.buckets, simulated.buckets);
            out.innerHTML = await renderDiffHtml(parsed.manifest, simulated.manifest, this._lastDiff, "simulated");
            console.log("lancer-npc-import | lcp-diff | single-file (parsed vs sim)", {
                file: file.name,
                parsed,
                simulated,
                diff: this._lastDiff
            });
        }
        catch (e)
        {
            console.error("lancer-npc-import | lcp-diff | failed", e);
            out.innerHTML = await statusHtml(`Error: ${e.message ?? ""}`, true);
        }
    }

    _exportBoth()
    {
        if (!this._lastA || !this._lastB)
        {
            ui.notifications.warn("Run Compare first.");
            return;
        }
        const payload = {
            generatedAt: new Date().toISOString(),
            a: {
                fileName: this._pickedA?.name ?? null,
                manifest: this._lastA.manifest,
                buckets: this._lastA.buckets
            },
            b: {
                fileName: this._pickedB?.name ?? null,
                manifest: this._lastB.manifest,
                buckets: this._lastB.buckets
            },
            diff: this._lastDiff
        };
        const json = JSON.stringify(payload, null, 2);
        const baseA = (this._pickedA?.name ?? "a").replace(/\.lcp$/i, "");
        const baseB = (this._pickedB?.name ?? "b").replace(/\.lcp$/i, "");
        const filename = `lcp-diff_${baseA}__VS__${baseB}.json`;
        const save = globalThis.saveDataToFile ?? foundry.utils?.saveDataToFile;
        if (typeof save === "function")
        {
            save(json, "application/json", filename);
            ui.notifications.info(`Exported ${filename}`);
            return;
        }
        const blob = new Blob([json], { type: "application/json" });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = filename;
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        ui.notifications.info(`Exported ${filename}`);
    }

    _logToConsole()
    {
        if (!this._lastDiff)
        {
            ui.notifications.warn("Run Compare first.");
            return;
        }
        console.log("lancer-npc-import | lcp-diff | A", this._lastA);
        console.log("lancer-npc-import | lcp-diff | B", this._lastB);
        console.log("lancer-npc-import | lcp-diff | diff", this._lastDiff);
        ui.notifications.info("LCP diff dumped to console.");
    }
}

export async function openLcpDebugDiff()
{
    new LcpDebugDiffApp().render(true);
}

export class LcpDebugDiffMenu extends ApplicationV2
{
    async render()
    {
        openLcpDebugDiff();
        return this;
    }
}
