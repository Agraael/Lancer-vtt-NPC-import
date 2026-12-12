import { NpciDialog } from "./npci-dialog.js";
import { renderNpciTemplateSync } from "./npci-templates.js";

const DRAWER_WIDTH = 300;
const MARKS = {
    queued: "fa-clock",
    running: "fa-rotate fa-spin",
    ok: "fa-check",
    same: "fa-minus",
    warn: "fa-circle-exclamation",
    fail: "fa-xmark"
};
const MARK_LABELS = { queued: "Queued", running: "Running", ok: "Done", same: "No changes", warn: "Done with warnings", fail: "Failed" };

function _clock()
{
    const now = new Date();
    return [now.getHours(), now.getMinutes(), now.getSeconds()].map(part => String(part).padStart(2, "0")).join(":");
}

function _finished(entry)
{
    return entry.status !== "queued" && entry.status !== "running";
}

function _runMarkHtml(status)
{
    return MARKS[status] ? `<i class="cc-run fas ${MARKS[status]}" title="${MARK_LABELS[status]}"></i>` : "";
}

export function setRunMark($rows, status)
{
    $rows.attr("data-run", status || null).find(".cc-run").remove();
    $rows.find(".cc-dot").after(_runMarkHtml(status));
}

export class SyncLog
{
    constructor(title, subtitle = "")
    {
        this.title = title;
        this.subtitle = subtitle;
        this.entries = [];
        this.current = -1;
        this.summary = "";
        this.listeners = new Set();
    }

    subscribe(listener)
    {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    _emit(index = -1)
    {
        for (const listener of this.listeners)
            listener(this, index);
    }

    get progress()
    {
        const total = this.entries.length;
        const done = this.entries.filter(_finished).length;
        return { done, total, percent: total ? Math.round((done / total) * 100) : 0 };
    }

    start(items)
    {
        this.entries = items.map(item => ({ name: item.name, meta: item.meta || "", status: "queued", result: "Queued", time: "", lines: [] }));
        this.current = -1;
        this.summary = "";
        this._emit();
    }

    begin(index, result)
    {
        const entry = this.entries[index];
        if (!entry)
            return;
        this.current = index;
        Object.assign(entry, { status: "running", result, time: _clock() });
        this._emit(index);
    }

    addLog(message, type = "info")
    {
        const entry = this.entries[this.current];
        if (!entry)
            return;
        entry.lines.push({ text: String(message), warn: type === "warning" || type === "error" });
        this._emit(this.current);
    }

    finish(index, status, result)
    {
        const entry = this.entries[index];
        if (!entry)
            return;
        entry.status = status === "ok" && entry.lines.some(line => line.warn) ? "warn" : status;
        entry.result = result;
        this._emit(index);
    }

    complete(counts)
    {
        const parts = Object.entries(counts).filter(([, count]) => count > 0).map(([label, count]) => `${count} ${label}`);
        this.summary = ["Done", ...parts].join(" · ");
        this.current = -1;
        this._emit();
    }

    html({ closable = false } = {})
    {
        const { done, total, percent } = this.progress;
        const counts = { ok: 0, warn: 0, fail: 0 };
        for (const entry of this.entries)
        {
            if (entry.status === "ok" || entry.status === "same")
                counts.ok++;
            else if (entry.status === "warn" || entry.status === "fail")
                counts[entry.status]++;
        }
        return renderNpciTemplateSync("sync-log/log.html", {
            head: { title: this.title, subtitle: this.subtitle, closable },
            busy: done < total,
            percent,
            done,
            total,
            counts,
            entries: this.entries.map(entry => ({ ...entry, mark: MARKS[entry.status] })),
            summary: this.summary
        });
    }
}

function _paint(host, log, options)
{
    const previous = host.querySelector(".cc-log-list")?.scrollTop ?? 0;
    host.innerHTML = log
        ? log.html(options)
        : renderNpciTemplateSync("sync-log/empty.html", { head: { title: "Log", subtitle: "", closable: options.closable } });
    const list = host.querySelector(".cc-log-list");
    if (!list)
        return;
    list.scrollTop = previous;
    const active = list.querySelector(".cc-log-entry[data-status='running']");
    if (!active)
        return;
    const bottom = active.offsetTop + active.offsetHeight;
    if (active.offsetTop < list.scrollTop || bottom > list.scrollTop + list.clientHeight)
        list.scrollTop = bottom - list.clientHeight + 4;
}

export function windowLog(title, subtitle)
{
    const log = new SyncLog(title, subtitle);
    const paintInto = root =>
    {
        const host = root?.find(".cc-log-host")[0];
        if (host)
            _paint(host, log, {});
    };
    let unsubscribe = null;
    const dialog = new NpciDialog({
        title,
        content: renderNpciTemplateSync("sync-log/window.html"),
        buttons: {
            close: { icon: '<i class="fas fa-check"></i>', label: "Close" }
        },
        default: "close",
        render: paintInto,
        close: () => unsubscribe?.()
    }, {
        width: 340,
        height: 560,
        resizable: true,
        classes: ["cc-log-window", "lancer-dialog-base", "lancer-no-title"]
    });
    unsubscribe = log.subscribe(() => paintInto($(dialog.element)));
    dialog.render(true);
    return log;
}

export class LogDrawer
{
    constructor(app)
    {
        this.app = app;
        this.log = null;
        this.element = null;
        this.observer = null;
        this.isOpen = false;
        this.unsubscribe = null;
        this.onResize = () => this.place();
    }

    _ensure()
    {
        if (this.element)
            return this.element;
        const element = document.createElement("div");
        element.className = "cc-log-drawer lancer-dialog-base";
        element.addEventListener("pointerdown", event =>
        {
            if (event.button === 0 && event.target.closest("[data-action='close-log']"))
            {
                this.hide();
                return;
            }
            this.app.bringToFront?.();
        });
        const appElement = this.app.element;
        if (appElement)
            appElement.before(element);
        else
            document.body.append(element);
        this.element = element;
        this.render();
        return element;
    }

    attach(log)
    {
        this.unsubscribe?.();
        this.log = log;
        this.unsubscribe = log.subscribe(() => this.render());
        this.render();
    }

    render()
    {
        if (this.element)
            _paint(this.element, this.log, { closable: true });
    }

    place()
    {
        const element = this.element;
        const appElement = this.app.element;
        if (!element || !appElement)
            return;
        const rect = appElement.getBoundingClientRect();
        const openLeft = rect.right + DRAWER_WIDTH + 12 > window.innerWidth && rect.left - DRAWER_WIDTH - 12 >= 0;
        const appZ = Number.parseInt(getComputedStyle(appElement).zIndex, 10);
        const flip = element.classList.contains("cc-left") !== openLeft && !element.classList.contains("cc-open");
        if (flip)
            element.style.transition = "none";
        element.classList.toggle("cc-left", openLeft);
        if (flip)
        {
            element.getBoundingClientRect();
            element.style.transition = "";
        }
        element.classList.toggle("cc-hidden", this.app.minimized || !appElement.isConnected);
        Object.assign(element.style, {
            top: `${rect.top + 14}px`,
            left: `${openLeft ? rect.left - DRAWER_WIDTH + 6 : rect.right - 6}px`,
            width: `${DRAWER_WIDTH}px`,
            height: `${Math.max(0, rect.height - 28)}px`,
            zIndex: String(Number.isFinite(appZ) ? appZ : 99)
        });
    }

    show()
    {
        const element = this._ensure();
        if (this.isOpen)
            return;
        this.isOpen = true;
        this.app.bringToFront?.();
        this.place();
        element.getBoundingClientRect();
        element.classList.add("cc-open");
        this.app.element?.querySelector(".cc-log-toggle")?.classList.add("cc-on");
        const appElement = this.app.element;
        if (appElement)
        {
            this.observer = new MutationObserver(() => this.place());
            this.observer.observe(appElement, { attributes: true, attributeFilter: ["style", "class"] });
        }
        window.addEventListener("resize", this.onResize);
    }

    hide()
    {
        this.isOpen = false;
        this.element?.classList.remove("cc-open");
        this.app.element?.querySelector(".cc-log-toggle")?.classList.remove("cc-on");
        this.observer?.disconnect();
        this.observer = null;
        window.removeEventListener("resize", this.onResize);
    }

    toggle()
    {
        if (this.isOpen)
            this.hide();
        else
            this.show();
    }

    destroy()
    {
        this.hide();
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.element?.remove();
        this.element = null;
    }
}
