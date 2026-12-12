/* global game, ui, Dialog, foundry, FormApplication */

// Reconcile each non-manual actor's prototype token size to its Lancer system.size so drops snap right.
// Half-size (0.5) units stay 1x1 (the half-size visual is a Lancer Automations feature).

import { NpciDialog } from "./npci-dialog.js";
import { renderNpciTemplate } from "./npci-templates.js";

function _expectedSize(actor)
{
    const size = actor.system?.size;
    if (typeof size !== 'number')
        return null;
    return Math.max(1, Math.round(size));
}

function _needsFix(actor)
{
    const expected = _expectedSize(actor);
    if (expected === null)
        return false;
    const proto = actor.prototypeToken;
    if (!proto || proto.flags?.lancer?.manual_token_size)
        return false;
    return proto.width !== expected || proto.height !== expected;
}

export async function fixTokenSizes()
{
    if (!game.user.isGM)
    {
        ui.notifications.warn("Only a GM can fix token sizes.");
        return;
    }

    const candidates = game.actors.filter(_needsFix);
    if (candidates.length === 0)
    {
        ui.notifications.info("All prototype token sizes already match their Lancer size.");
        return;
    }

    const rows = candidates.slice(0, 30).map(actor =>
    {
        const proto = actor.prototypeToken;
        const size = _expectedSize(actor);
        return { name: actor.name, from: `${proto.width}x${proto.height}`, to: `${size}x${size}` };
    });

    const confirmed = await NpciDialog.confirm({
        title: "Fix Token Sizes",
        content: await renderNpciTemplate("fix-token-sizes.html", { count: candidates.length, rows, more: Math.max(0, candidates.length - 30) }),
        yes: () => true,
        no: () => false,
        defaultYes: true
    });
    if (!confirmed)
        return;

    let fixed = 0;
    for (const actor of candidates)
    {
        const size = _expectedSize(actor);
        try
        {
            await actor.update({ 'prototypeToken.width': size, 'prototypeToken.height': size });
            fixed++;
        }
        catch (e)
        {
            console.warn(`lancer-npc-import | Failed to fix token size for ${actor.name}:`, e);
        }
    }
    ui.notifications.info(`Fixed ${fixed} prototype token size(s).`);
}

export class FixTokenSizesMenu extends foundry.applications.api.ApplicationV2
{
    async render()
    {
        fixTokenSizes();
        return this;
    }
}
