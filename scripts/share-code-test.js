import {
    CORS_PROXIES,
    getV3ApiBase,
    getV3ApiKey,
    cdnFetch
} from "./v3-api.js";
import { NpciDialog } from "./npci-dialog.js";
import { renderNpciTemplate, renderNpciTemplateSync } from "./npci-templates.js";

async function testOne(proxy, v3Url, headers)
{
    const wrapped = proxy.wrap(v3Url);
    const out = { proxy: proxy.name, ok: false, status: null, body: "", parsed: null, error: null };
    try
    {
        const resp = await fetch(wrapped, { method: "GET", headers });
        out.status = resp.status;
        const text = await resp.text();
        out.body = text;
        try
        {
            out.parsed = JSON.parse(text);
            out.ok = resp.ok;
        }
        catch (e)
        {
            out.error = `non-JSON body: ${e.message}`;
        }
    }
    catch (e)
    {
        out.error = e.message;
    }
    return out;
}

async function fetchCdnFromEntry(entry)
{
    const uri = entry?.uri;
    if (!uri)
        return null;
    try
    {
        const resp = await cdnFetch(uri);
        const text = await resp.text();
        try
        {
            return { ok: resp.ok, status: resp.status, parsed: JSON.parse(text) };
        }
        catch (e)
        {
            return { ok: false, status: resp.status, error: `non-JSON: ${e.message}`, body: text.slice(0, 300) };
        }
    }
    catch (e)
    {
        return { ok: false, error: e.message };
    }
}


function proxyView(result)
{
    return {
        proxy: result.proxy,
        ok: result.ok,
        status: result.status === null ? "(no response)" : result.status,
        json: result.parsed ? JSON.stringify(result.parsed, null, 2) : "",
        error: result.error || "",
        raw: result.body.slice(0, 500)
    };
}

function cdnView(cdn)
{
    if (!cdn)
        return null;
    if (cdn.parsed)
        return { json: JSON.stringify(cdn.parsed, null, 2), status: cdn.status };
    return { json: "", status: cdn.status ?? "?", error: cdn.error || "", body: cdn.body || "" };
}

function wireCopyButtons(rootEl)
{
    rootEl.querySelectorAll(".sct-copy").forEach(btn =>
    {
        btn.addEventListener("click", async (ev) =>
        {
            ev.preventDefault();
            const head = btn.closest(".sct-proxy-head");
            const pre = head?.parentElement?.querySelector("pre.sct-json[data-copy]");
            const text = pre?.getAttribute("data-copy") || pre?.textContent || "";
            if (!text)
                return;
            try
            {
                await navigator.clipboard.writeText(text);
                const orig = btn.innerHTML;
                btn.innerHTML = '<i class="fas fa-check"></i> Copied';
                setTimeout(() => { btn.innerHTML = orig; }, 1200);
            }
            catch (e)
            {
                console.warn("lancer-npc-import | share-code-test | clipboard write failed:", e);
                ui.notifications?.warn("Copy failed - select the JSON manually");
            }
        });
    });
}

async function testDirect(url, headers)
{
    const out = { proxy: "direct (no proxy)", ok: false, status: null, body: "", parsed: null, error: null };
    try
    {
        const resp = await fetch(url, { method: "GET", headers, cache: "no-store" });
        out.status = resp.status;
        const text = await resp.text();
        out.body = text;
        try { out.parsed = JSON.parse(text); out.ok = resp.ok; }
        catch (e) { out.error = `non-JSON body: ${e.message}`; }
    }
    catch (e)
    {
        out.error = e.message;
    }
    return out;
}

async function runTest(html, code)
{
    const out = html.querySelector(".sct-output");
    out.innerHTML = await renderNpciTemplate("share-code/info.html", { code, count: CORS_PROXIES.length });

    const v3Url = `${getV3ApiBase()}/code?scope=item&codes=${encodeURIComponent(JSON.stringify([code]))}&_=${Date.now()}`;
    const headers = { "Content-Type": "application/json", "x-api-key": getV3ApiKey() };

    const directResult = await testDirect(v3Url, headers);

    const results = [directResult];
    for (const proxy of CORS_PROXIES)
        results.push(await testOne(proxy, v3Url, headers));

    const successful = results.find(result => result.ok && result.parsed);
    let cdn = null;
    if (successful)
    {
        const entry = Array.isArray(successful.parsed) ? successful.parsed[0] : successful.parsed;
        if (entry?.uri)
            cdn = cdnView(await fetchCdnFromEntry(entry));
    }

    out.innerHTML = await renderNpciTemplate("share-code/results.html", { successful: successful?.proxy ?? "", results: results.map(proxyView), cdn });
    wireCopyButtons(out);
}

export function openShareCodeTest()
{
    const content = renderNpciTemplateSync("share-code/test.html");
    const dialog = new NpciDialog({
        title: "Share Code Test",
        content,
        buttons: {
            close: { icon: '<i class="fas fa-times"></i>', label: "Close" }
        },
        default: "close",
        render: html =>
        {
            const root = html instanceof HTMLElement ? html : html[0];
            const input = root.querySelector(".sct-code");
            const testButton = root.querySelector(".sct-go");
            const runEnteredCode = () =>
            {
                const code = (input.value || "").trim().toUpperCase();
                if (!code)
                    return;
                runTest(root, code);
            };
            testButton.addEventListener("click", event => { event.preventDefault(); runEnteredCode(); });
            input.addEventListener("keydown", event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); runEnteredCode(); } });
            input.focus();
        }
    }, {
        width: 720,
        height: 600,
        resizable: true,
        classes: ["lancer-share-code-test", "lancer-dialog-base", "lancer-no-title"]
    });
    dialog.render(true);
}

export class ShareCodeTestMenu extends foundry.applications.api.ApplicationV2
{
    async render()
    {
        openShareCodeTest();
        return this;
    }
}
