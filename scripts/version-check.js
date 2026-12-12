/*global game, console, fetch, Dialog, foundry, window */

import { NpciDialog } from "./npci-dialog.js";
import { renderNpciTemplate } from "./npci-templates.js";

export async function checkModuleUpdate(moduleId)
{
    if (!game.user.isGM)
    {
        return;
    }

    const module = game.modules.get(moduleId);
    if (!module)
    {
        return;
    }

    let manifestUrl = module.manifest;
    if (!manifestUrl)
    {
        return;
    }

    try
    {
        let remoteVersion;
        let releaseNotes = "";

        if (manifestUrl.includes("github.com") && manifestUrl.includes("/releases/"))
        {
            const parts = manifestUrl.split("/");
            const owner = parts[3];
            const repo = parts[4];
            const apiUrl = `https://api.github.com/repos/${owner}/${repo}/releases`;

            const apiResponse = await fetch(apiUrl);
            if (apiResponse.ok)
            {
                const allReleases = await apiResponse.json();
                const missed = allReleases.filter(release =>
                {
                    const version = release.tag_name.replace(/^v/, "");
                    return foundry.utils.isNewerVersion(version, module.version);
                });
                if (missed.length > 0)
                {
                    remoteVersion = missed[0].tag_name.replace(/^v/, "");
                    releaseNotes = missed
                        .map(release => `## ${release.tag_name}\n${release.body || ""}`)
                        .join("\n\n---\n\n");
                }
            }
            else
            {
                const rawUrl = `https://raw.githubusercontent.com/${owner}/${repo}/main/module.json`;
                const rawResponse = await fetch(rawUrl);
                if (rawResponse.ok)
                {
                    const remoteManifest = await rawResponse.json();
                    remoteVersion = remoteManifest.version;
                }
            }
        }
        else
        {
            const response = await fetch(manifestUrl);
            if (response.ok)
            {
                const remoteManifest = await response.json();
                remoteVersion = remoteManifest.version;
            }
        }

        if (remoteVersion && foundry.utils.isNewerVersion(remoteVersion, module.version))
        {
            const lastNotified = game.settings.get(moduleId, 'lastNotifiedVersion');
            if (lastNotified !== remoteVersion)
            {
                await showUpdateDialog(module, remoteVersion, releaseNotes);
            }
        }
    }
    catch (error)
    {
        console.error(`${moduleId} | Version check failed:`, error);
    }
}

async function showUpdateDialog(module, newVersion, releaseNotes = "")
{
    const notes = releaseNotes ? new window.showdown.Converter().makeHtml(releaseNotes) : "";
    const dialogContent = await renderNpciTemplate("version-check.html", { title: module.title, newVersion, version: module.version, notes });

    new NpciDialog({
        title: `${module.title} Update`,
        content: dialogContent,
        buttons: {
            dismiss: {
                icon: '<i class="fas fa-times"></i>',
                label: "Dismiss",
                callback: () =>
                {
                    game.settings.set(module.id, 'lastNotifiedVersion', newVersion);
                }
            },
            later: {
                icon: '<i class="fas fa-clock"></i>',
                label: "Remind Me Later"
            }
        },
        default: "dismiss"
    }, {
        classes: ["lancer-dialog-base", "lancer-no-title"],
        width: 500
    }).render(true);
}
