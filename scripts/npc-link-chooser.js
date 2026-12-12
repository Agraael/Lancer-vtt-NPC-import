// Per-NPC link chooser dialog: shown when Link Actors has more than one
// same-name candidate, or when the user opts in to picking explicitly.

import { NpciDialog } from "./npci-dialog.js";
import { renderNpciTemplateSync } from "./npci-templates.js";

function _candidate(actor, checked, isLinkedAlready)
{
    const folder = actor.folder?.name ? `Folder: ${actor.folder.name}` : "(no folder)";
    const lid = actor.system?.lid ? ` · lid: ${actor.system.lid}` : "";
    return { id: actor.id, name: actor.name, checked, linked: isLinkedAlready, meta: `${folder}${lid}` };
}

export async function showLinkChooser(cloudNpc, alreadyLinked = [])
{
    const nameLower = (cloudNpc.json?.name || cloudNpc.name || "").toLowerCase();
    const sameName = game.actors.filter(actor =>
        actor.type === "npc" && actor.name.toLowerCase() === nameLower
    );
    const initialLinkedIds = new Set(alreadyLinked.map(actor => actor.id));
    const initialUnion = [...alreadyLinked];
    for (const actor of sameName)
        if (!initialLinkedIds.has(actor.id))
            initialUnion.push(actor);
    let candidateIds = new Set(initialUnion.map(actor => actor.id));
    let checkedIds = new Set(initialUnion.map(actor => actor.id));

    return new Promise((resolve) =>
    {
        function content()
        {
            const candidates = [...candidateIds].map(id => game.actors.get(id)).filter(Boolean);
            const options = game.actors
                .filter(actor => actor.type === "npc" && !candidateIds.has(actor.id))
                .sort((actorA, actorB) => actorA.name.localeCompare(actorB.name))
                .map(actor => ({ id: actor.id, label: `${actor.name}${actor.folder?.name ? ` (${actor.folder.name})` : ""}` }));
            return renderNpciTemplateSync("link-chooser.html", {
                name: cloudNpc.json?.name || cloudNpc.name,
                candidates: candidates.map(actor => _candidate(actor, checkedIds.has(actor.id), initialLinkedIds.has(actor.id))),
                options
            });
        }

        const dialog = new NpciDialog({
            title: "Link Cloud NPC",
            content: content(),
            buttons: {
                link: {
                    icon: '<i class="fas fa-link"></i>',
                    label: "Apply",
                    callback: (html) =>
                    {
                        const checkedNow = new Set();
                        html.find(".link-candidate-check:checked").each(function()
                        {
                            checkedNow.add($(this).data("actor-id"));
                        });
                        const toLink = [];
                        const toUnlink = [];
                        for (const id of candidateIds)
                        {
                            const actor = game.actors.get(id);
                            if (!actor)
                                continue;
                            const was = initialLinkedIds.has(id);
                            const now = checkedNow.has(id);
                            if (now)
                                toLink.push(actor);
                            else if (was)
                                toUnlink.push(actor);
                        }
                        resolve({ toLink, toUnlink });
                    }
                },
                skip: {
                    icon: '<i class="fas fa-forward"></i>',
                    label: "Skip",
                    callback: () => resolve({ toLink: [], toUnlink: [] })
                },
                cancel: {
                    icon: '<i class="fas fa-times"></i>',
                    label: "Cancel All",
                    callback: () => resolve(null)
                }
            },
            default: "link",
            render: () => wireAdd(),
            close: () => resolve({ toLink: [], toUnlink: [] })
        }, {
            width: 520,
            height: "auto",
            classes: ["link-chooser-dialog", "lancer-dialog-base", "lancer-no-title"]
        });

        // Re-render when the user adds another actor.
        dialog.render(true);
        const wireAdd = () =>
        {
            if (!dialog.element)
                return;
            const $root = $(dialog.element);
            $root.find("#link-add-btn").off("click").on("click", () =>
            {
                const id = String($root.find("#link-add-pick").val() || "");
                if (!id)
                    return;
                candidateIds.add(id);
                checkedIds.add(id);
                // Preserve currently checked state of others
                $root.find(".link-candidate-check").each(function()
                {
                    const aid = $(this).data("actor-id");
                    if ($(this).prop("checked"))
                        checkedIds.add(aid);
                    else
                        checkedIds.delete(aid);
                });
                const $content = $root.find(".dialog-content");
                $content.html(content());
                wireAdd();
            });
        };
    });
}

export async function applyLink(actors, npcId)
{
    for (const actor of actors)
        await actor.update({ "system.lid": npcId });
    return actors.length;
}

export async function applyUnlink(actors)
{
    for (const actor of actors)
        await actor.update({ "system.lid": "" });
    return actors.length;
}
