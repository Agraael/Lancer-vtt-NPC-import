import { MODULE_ID } from "./utils.js";

export const npciTemplatePath = (name) => `modules/${MODULE_ID}/templates/${name}`;

const HANDLEBARS_OPTIONS = { allowProtoMethodsByDefault: true, allowProtoPropertiesByDefault: true };

const SYNC_TEMPLATES = [
    "auth/login.html",
    "cloud/rail.html",
    "cloud/window.html",
    "cloud/loading.html",
    "cloud/run-button.html",
    "link-chooser.html",
    "parts/portrait.html",
    "parts/pan.html",
    "parts/chip.html",
    "parts/changes-table.html",
    "parts/diff-chips.html",
    "parts/filter-chips.html",
    "pilot/row.html",
    "pilot/list.html",
    "pilot/panel.html",
    "pilot/no-selection.html",
    "pilot/summary.html",
    "pilot/weapon-line.html",
    "pilot/weapons.html",
    "pilot/bond.html",
    "pilot/mech.html",
    "pilot/dossier.html",
    "npc/source.html",
    "npc/panel.html",
    "npc/features.html",
    "npc/unlink.html",
    "npc/copies.html",
    "npc/dossier.html",
    "npc/no-selection.html",
    "refresh/progress.html",
    "refresh/picker.html",
    "refresh/main.html",
    "share-code/test.html",
    "sync-log/head.html",
    "sync-log/log.html",
    "sync-log/empty.html",
    "sync-log/window.html",
    "v3/options.html",
    "v3/toggles.html",
    "v3/categories.html",
    "v3/control.html",
    "v3/weapons.html",
    "v3/cell.html",
    "v3/groups.html",
    "v3/kind-tiles.html",
    "v3/form.html",
    "lcp-shim/summary.html",
    "v3/chip-tip.html"
];

export function preloadNpciTemplates()
{
    return foundry.applications.handlebars.loadTemplates(SYNC_TEMPLATES.map(npciTemplatePath));
}

export async function renderNpciTemplate(name, context = {})
{
    return foundry.applications.handlebars.renderTemplate(npciTemplatePath(name), context);
}

export function renderNpciTemplateSync(name, context = {})
{
    const template = globalThis.Handlebars.partials[npciTemplatePath(name)];
    if (typeof template !== "function")
        throw new Error(`${MODULE_ID} | template ${name} is not preloaded`);
    return template(context, HANDLEBARS_OPTIONS);
}
