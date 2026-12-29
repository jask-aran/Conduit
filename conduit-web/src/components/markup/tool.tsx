import { batch, createEffect, createMemo, createResource, createSignal, For, Index, on, onCleanup, onMount, Show, type JSX } from "solid-js";
import { createStore, produce, reconcile, unwrap } from "solid-js/store";
import { Portal } from "solid-js/web";
import { drawingBox, MarkupAsk, MarkupBar, MarkupDrawing, MarkupLayer, MarkupMark, MarkupNote, MarkupNotes, MarkupText, markupInkColour, MARKUP_INKS, MARKUP_TEXT, type MarkupBox, type MarkupDrawingKind, type MarkupInk, type MarkupPoint, type MarkupShape, type MarkupToolKind, type MarkupWeight } from "@/components/ui/markup";
import { captureHeld, captureScreen, cropAreas, previewOf, type Capture } from "./capture";
import { MARKUP_CAPABILITIES, type MarkupAt, type MarkupHost, type MarkupListener, type MarkupPlace, type MarkupSent, type MarkupThread } from "./host";
import { marginColumn, unsentAnchors, MARKUP_STATES, UNSENT } from "./margin";
import { createPieces } from "./pieces";
import { textAt } from "./text";

/** What a comment was made on: a screenshot of the page, or the live page. Its marks show on that one. */
type View = "screenshot" | "page";
/** `text`: words put on the page at its one point; `size`: what they measure, once written. */
type Drawing = { kind: MarkupDrawingKind | "text"; points: MarkupPoint[]; ink: MarkupInk; weight?: MarkupWeight; font?: number; text?: string; size?: { width: number; height: number } };
/**
 * One comment. `reach`: how far a drag went past what it locked onto, each side (px); the dragged area is the pieces' box grown by it.
 * `drawings`: what was drawn for it, any number; `from`: where its pieces' box was when the last was drawn, so they follow the pieces on the live page.
 * `general`: about nothing on the page in particular. `whole`: the page's picture itself. Neither has elements or a mark.
 * `place`: the place it is about, as its surface says it (MarkupPlace), which it follows; `quote`, what that said when chosen, where a comment quotes it.
 * `elements` is then the piece it is in, where it is the page's own text.
 * `preview`: the picture a note shows of it. `sent`: its number in a live item it has gone to; it is then a thread, not to be changed.
 */
type Selection = { id: number; elements: Element[]; comment: string; on: View; reach?: MarkupBox; drawings?: Drawing[]; from?: { left: number; top: number }; place?: MarkupPlace; quote?: string; general?: true; whole?: true; preview?: string; sent?: number };
const GENERAL = "General note";
const WHOLE = "Screenshot";
type Tool = MarkupToolKind;
const DRAW_KEYS: Record<string, Tool> = { v: "select", q: "quote", p: "pen", h: "highlight", s: "shape", l: "shape", a: "shape", b: "shape", t: "text", e: "erase" };
const SHAPE_KEYS: Record<string, MarkupShape> = { l: "line", a: "arrow", b: "box" };
/** The tools that draw in an ink, each keeping its own: a highlighter is not the pen's colour or size. */
type Inked = "pen" | "highlight" | "shape" | "text";
const INKS = Object.keys(MARKUP_INKS) as MarkupInk[];
/** The eraser takes a drawing it comes this near (px). */
const ERASE_REACH = 8;
const DRAWN: Record<Drawing["kind"], string> = { pen: "Pen", highlight: "Highlight", line: "Line", arrow: "Arrow", box: "Box", text: "Text" };
/** What is kept of selected text (characters). */
const QUOTE_CHARS = 1000;
/** A pen's line keeps a point each time the pointer has gone this far (px); an item is sent at most this many. */
const PEN_STEP = 2;
const SENT_POINTS = 64;
const WAITING_EVERY_MS = 3000;
/** A shell that does not answer with its picture in this long is not waited for. */
const PICTURE_WAIT_MS = 2000;
const HAND_KEY = "ui-markup.hand";
const LIVE_KEY = "ui-markup.live";
type Waiter = MarkupListener;
/** Whether the tool's layer has the pointer, or the app under it. */
export type MarkupMode = "select" | "use";
type Mode = MarkupMode;
const DRAG_SLOP = 5;
const CROP_MARGIN = 24;
const NOTE_GAP = 10;

// What the app has taken off the page (a row it redrew) is marked where it last was, not at the corner a gone element measures as.
const lastRect = new WeakMap<Element, DOMRect>();
const rectOf = (element: Element) => {
  if (!element.isConnected) return lastRect.get(element) ?? element.getBoundingClientRect();
  const rect = element.getBoundingClientRect();
  lastRect.set(element, rect);
  return rect;
};
const around = (boxes: MarkupBox[]): MarkupBox => {
  const left = Math.min(...boxes.map((box) => box.left)), top = Math.min(...boxes.map((box) => box.top));
  return { left, top, width: Math.max(...boxes.map((box) => box.left + box.width)) - left, height: Math.max(...boxes.map((box) => box.top + box.height)) - top };
};
const boxOf = (elements: Element[]): MarkupBox => around(elements.map(rectOf));
const sameBox = (a: MarkupBox | null, b: MarkupBox | null) => a === b || Boolean(a && b && a.left === b.left && a.top === b.top && a.width === b.width && a.height === b.height);
const ends = (drawing: Drawing) => [drawing.points[0]!, drawing.points[drawing.points.length - 1]!] as const;
const drawnBox = (drawing: Drawing): MarkupBox => drawing.kind === "text" ? { left: drawing.points[0]![0], top: drawing.points[0]![1], width: drawing.size?.width ?? 0, height: drawing.size?.height ?? 0 }
  : drawingBox(lined(drawing) ? drawing.points : ends(drawing));
/** Drawn through every point, not from its first to its last. */
const lined = (drawing: { kind: Drawing["kind"] }) => drawing.kind === "pen" || drawing.kind === "highlight";
const nearLine = (x: number, y: number, from: MarkupPoint, to: MarkupPoint) => {
  const dx = to[0] - from[0], dy = to[1] - from[1], along = dx || dy ? Math.max(0, Math.min(1, ((x - from[0]) * dx + (y - from[1]) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(x - from[0] - along * dx, y - from[1] - along * dy) <= ERASE_REACH;
};
/** Whether a point is on a drawing: on a line, or in a box or in words. */
const touches = (drawing: Drawing, x: number, y: number) => {
  if (lined(drawing) || drawing.kind === "arrow" || drawing.kind === "line") { const line = lined(drawing) ? drawing.points : ends(drawing); return line.some((point, at) => nearLine(x, y, line[Math.max(0, at - 1)]!, point)); }
  const box = drawnBox(drawing);
  return x >= box.left - ERASE_REACH && x <= box.left + box.width + ERASE_REACH && y >= box.top - ERASE_REACH && y <= box.top + box.height + ERASE_REACH;
};
const frames = (count: number) => new Promise<void>((resolve) => { const next = (left: number) => left ? requestAnimationFrame(() => next(left - 1)) : resolve(); next(count); });

/** `keys`: the chord that opens the tool, as the bar shows it. `hidden`: what it is put over is not shown just now (it stands over the page, not in it), so
 *  neither is anything of the tool's, and it takes no keys. `moving`: what it is put over is moving, so its bar fades out until it stops; its marks and notes stay. */
export function MarkupTool(props: { host: MarkupHost; mode: Mode; onMode: (mode: Mode) => void; onClose: () => void; keys?: () => string[]; hidden?: boolean; moving?: boolean }) {
  const host = props.host, transport = host.transport;
  const { again, describe, nameOf, pieceRoot, piecesWithin, placeOf, sourceOf, under } = createPieces(host.names, host.anchors);
  const places = new WeakMap<Element, ReturnType<typeof placeOf>>();
  const placed = (elements: Element[]) => { for (const element of elements) if (!places.has(element)) places.set(element, placeOf(element)); return elements; };
  const [selections, setSelections] = createStore<Selection[]>([]);
  const [openId, setOpenId] = createSignal<number | null>(null);
  const [cursor, setCursor] = createSignal<Element | null>(null);
  const [marquee, setMarquee] = createSignal<MarkupBox | null>(null);
  // What this host offers; nothing else is reachable, by the bar or by a key.
  const can = { ...MARKUP_CAPABILITIES, ...host.capabilities };
  const offered = (tool: Tool | "note") => can.tools.includes(tool);
  const drawingTool = (["pen", "highlight", "shape", "text"] as const).find(offered);
  const [pointerTool, setPointerTool] = createSignal<Tool>(offered("select") ? "select" : drawingTool ?? "select");
  const [stroke, setStroke] = createSignal<{ kind: MarkupDrawingKind; points: MarkupPoint[] } | null>(null);
  const [looks, setLooks] = createStore<Record<Inked, { ink: MarkupInk; weight: MarkupWeight }>>({ pen: { ink: "plain", weight: "medium" }, highlight: { ink: "amber", weight: "medium" }, shape: { ink: "plain", weight: "medium" }, text: { ink: "plain", weight: "medium" } });
  const inkedTool = (): Inked => { const tool = pointerTool(); return tool === "highlight" || tool === "shape" || tool === "text" ? tool : "pen"; };
  const ink = () => looks[inkedTool()].ink, weight = () => looks[inkedTool()].weight;
  const [textSize, setTextSize] = createSignal<number>(MARKUP_TEXT.rest);
  const setInk = (to: MarkupInk) => setLooks(inkedTool(), "ink", to), setWeight = (to: MarkupWeight) => setLooks(inkedTool(), "weight", to);
  const [shape, setShape] = createSignal<MarkupShape>("arrow");
  /** A place being chosen with the quote tool: what lies from the press (`quoteFrom`) to where the pointer is now. */
  const [quoting, setQuoting] = createSignal<MarkupPlace | null>(null);
  let quoteFrom: MarkupAt | null = null;
  /** The surface's places, else the page's text under the layer. */
  /** The tool's layer draws a place; else the surface does, told it as an anchor. */
  const drawsPlaces = can.marks === "layer";
  const placeAt = (from: MarkupAt, to: MarkupAt | null) => host.placeAt ? host.placeAt(from, to) : layer ? textAt(layer, from, to) : null;
  /** The ask box, by the tools, asking someone by name for a change to a place (null: the whole of what is marked up); `back`, where the keyboard was. Its words are kept until they are sent.
   *  `working`: the last request still unanswered, which the box's place says until it is. */
  const [asking, setAsking] = createSignal<{ place: MarkupPlace | null; name: string; back: Element | null } | null>(null), [askAt, setAskAt] = createSignal<JSX.CSSProperties | null>(null);
  const [draft, setDraft] = createSignal(""), [working, setWorking] = createSignal<{ item: string; label: string } | null>(null);
  // An ink as the page resolves it, for a note's picture.
  const colours = new Map<MarkupInk, string>();
  const colourOf = (name: MarkupInk) => {
    if (!colours.has(name) && layer) { const probe = document.createElement("i"); probe.style.color = markupInkColour(name); layer.append(probe); colours.set(name, getComputedStyle(probe).color); probe.remove(); }
    return colours.get(name) ?? "";
  };
  // A drawing's line as the layer draws it (its width and see-through), for a note's picture.
  const lines = new Map<string, { width: number; opacity: number }>();
  const lineOf = (drawing: Drawing) => {
    const key = `${drawing.kind} ${drawing.weight ?? "medium"}`;
    if (!lines.has(key) && layer) {
      const probe = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      probe.setAttribute("class", "ui-markup-drawing");
      probe.dataset.kind = drawing.kind;
      probe.dataset.weight = drawing.weight ?? "medium";
      layer.append(probe);
      const style = getComputedStyle(probe);
      lines.set(key, { width: parseFloat(style.strokeWidth) || 1, opacity: parseFloat(style.strokeOpacity) || 1 });
      probe.remove();
    }
    return lines.get(key);
  };
  const aimed = createMemo(() => { const drag = marquee(); return drag ? piecesWithin(drag) : []; });
  // A screen with no keyboard is not shown the chord.
  const touchOnly = matchMedia("(hover: none) and (pointer: coarse)").matches;
  // A phone's webview and browser have no display capture: there the item goes without a picture.
  const canCapture = Boolean(host.capturePage || navigator.mediaDevices?.getDisplayMedia);
  const screenshots = can.screenshot && canCapture;
  const capturePage = host.capturePage && (() => Promise.race([host.capturePage!(), new Promise<null>((resolve) => setTimeout(resolve, PICTURE_WAIT_MS, null))]));
  // A ribbon (or a slot) is on an artifact, which always has a thread to hand to: there the choice is not offered and handing is on.
  const [handing, setHand] = createSignal((() => { try { return localStorage.getItem(HAND_KEY) !== "off"; } catch { return true; } })());
  const hand = () => can.bar !== "foot" || handing();
  const keepHand = (on: boolean) => { setHand(on); try { localStorage.setItem(HAND_KEY, on ? "on" : "off"); } catch { /* this session only */ } };
  // A failed ask keeps who was last heard of: "No listener" is only ever what the receiver answered.
  let heard: Waiter[] | undefined;
  const [waiters, { refetch: askWaiters }] = createResource(() => can.listeners ? transport.listening().then((all) => heard = all, () => heard) : [] as Waiter[]);
  // Chosen here: this page's choice, or, where the receiver keeps a lead, the one asked of it until it answers.
  const [agentName, setAgentName] = createSignal<string | null>(null);
  const agent = () => { const all = waiters.latest ?? []; return all.find((waiter) => waiter.name === agentName()) ?? all.find((waiter) => waiter.lead) ?? all[0] ?? null; };
  const handTo = (name: string | null) => {
    setAgentName(name);
    // A session waiting in a terminal comes and goes: choosing one is this page's, never the artifact's lead.
    if (host.lead && (waiters.latest ?? []).find((waiter) => waiter.name === name)?.kind !== "session") void host.lead(name).then(() => askWaiters(), (error: Error) => host.notify("failed", error.message)).finally(() => { if (agentName() === name) setAgentName(null); });
  };
  const nextAgent = () => { const all = waiters.latest ?? []; handTo(all[(all.findIndex((waiter) => waiter.name === agent()?.name) + 1) % all.length]?.name ?? null); };
  /** Who a comment is for, whatever the bar hands to: a listener its words name with `@` (the longest that matches), else the one it was asked of. */
  const addressOf = (selection: Selection) => (waiters.latest ?? []).map((waiter) => waiter.name).sort((a, b) => b.length - a.length)
    .find((name) => new RegExp(`(?<!\\w)@${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`, "i").test(selection.comment)) ?? null;
  const forWhom = (selection: Selection) => { const to = addressOf(selection); return to ? { label: `For ${to}` } : undefined; };
  const [sending, setSending] = createSignal(false);
  const [capturing, setCapturing] = createSignal(false);
  // The screenshot. Where taking one asks nothing (a shell that takes its own; a browser that was already asked on this page) it is taken
  // as the tool opens, so what does not last (a toast, an answer mid-stream) stays to be marked; elsewhere when Screenshot is first chosen.
  const [picture, setPicture] = createSignal<{ url: string; capture: Capture } | null>(null);
  const atOpen = screenshots && (Boolean(host.capturePage) || captureHeld());
  const [taking, setTaking] = createSignal(atOpen);
  /** Why there is no picture to be had, when there is none. */
  const [noPicture, setNoPicture] = createSignal<string | null>(canCapture ? null : "this client cannot capture its display");
  const [view, setView] = createSignal<View>("page");
  const [shooting, setShooting] = createSignal<View | null>(null);
  /** What is looked at: while the app is in use, the app. */
  const showing = (): View => shooting() ?? (props.mode === "use" ? "page" : view());
  const [barLift, setBarLift] = createSignal(0);
  // Once sent, the item is a thread: its comments stay up with what the agent answers, and the person writes back.
  // Each look at it is merged into what is held, so a comment's card stays the card it was (and its field keeps the words being written).
  const [held, setHeld] = createStore<{ item: MarkupThread | null }>({ item: null });
  const thread = () => held.item;
  const setThread = (next: MarkupThread | null) => {
    if (!next || held.item?.id !== next.id) return setHeld("item", next);
    const { comments, ...rest } = next;
    batch(() => { setHeld("item", rest); setHeld("item", "comments", reconcile(comments, { key: "n" })); });
  };
  /** The list of what was sent before is looked at, to pick one to come back to. */
  const [listing, setListing] = createSignal(false);
  const [replyTo, setReplyTo] = createSignal<number | null | undefined>(undefined);
  const [reply, setReply] = createSignal("");
  const answered = can.deliveries[0] !== "one-way";
  /** Sent comments are the tool's to show, in its corner; with a margin they leave the tool as they go. */
  const cornered = answered && can.sent === "corner";
  const offersLive = can.listeners && (can.deliveries as readonly string[]).includes("live");
  const [earlier, { refetch: askEarlier }] = createResource(() => cornered ? transport.threads().catch(() => [] as MarkupSent[]) : [] as MarkupSent[]);
  const unread = () => (earlier.latest ?? []).filter((item) => item.unread);
  let following: ReturnType<typeof setInterval> | undefined;
  /** `alone`: the thread is all there is to look at (a batch that was sent, or one come back to); a live item's is followed while more is marked. */
  const [alone, setAlone] = createSignal(false);
  const follow = (id: string, only: boolean) => {
    const ask = () => void transport.thread(id, true).then(setThread, () => {});
    clearInterval(following);
    ask();
    following = setInterval(ask, WAITING_EVERY_MS);
    if (only) { setListing(false); setAlone(true); props.onMode("use"); }
  };
  /** From a thread, or the list of them, back to marking up; the item stays in the list to be come back to. */
  const leave = () => {
    clearInterval(following);
    batch(() => { setThread(null); setAlone(false); setListing(false); setReplyTo(undefined); });
    props.onMode("select");
    void askEarlier();
  };
  const sentBefore = () => { const all = earlier.latest ?? [], one = unread()[0] ?? (all.length === 1 ? all[0] : undefined); if (one) return follow(one.id, true); setListing(true); props.onMode("use"); };
  // "Send now": a comment goes as it is Done, where the host offers that and a session is listening; the person's choice is kept. Otherwise it waits for Send.
  const [wantsLive, setWantsLive] = createSignal(offersLive && (() => { try { return localStorage.getItem(LIVE_KEY) !== "off"; } catch { return true; } })());
  const keepLive = (on: boolean) => { setWantsLive(on); try { localStorage.setItem(LIVE_KEY, on ? "on" : "off"); } catch { /* this session only */ } };
  const live = () => wantsLive() && Boolean(agent());
  const [lastSent, setLastSent] = createSignal(0);
  let posting: Promise<void> = Promise.resolve();
  const startReply = (n: number | null) => { openNote(null); setReply(""); setReplyTo(n); queueMicrotask(() => noteField?.focus({ preventScroll: true })); };
  onCleanup(() => clearInterval(following));
  const answer = async () => {
    const item = thread(), about = replyTo(), words = reply().trim();
    if (!item || about === undefined || !words) return;
    setReply("");
    await transport.say(item.id, about, words).then(setThread, (error) => host.notify("failed", `Not said: ${error instanceof Error ? error.message : String(error)}`));
  };
  const settle = (n: number, resolved: boolean) => { const item = thread(); if (resolved) setReplyTo(undefined); if (item) void transport.resolve(item.id, n, resolved).then(setThread, (error) => host.notify("failed", `Not ${resolved ? "resolved" : "reopened"}: ${error instanceof Error ? error.message : String(error)}`)); };
  const saidOf = (n: number | null) => (thread()?.messages ?? []).filter((message) => message.n === n).map((message) => ({ from: message.from, at: message.at, text: message.text ?? (message.resolved ? "Resolved" : "Reopened") }));
  /** Where a sent comment stands, for its card. */
  const stateOf = (n: number) => { const comment = thread()?.comments.find((candidate) => candidate.n === n), said = saidOf(n); return comment?.resolved ? { label: "Resolved" } : comment?.working ? { label: "Working on it", busy: true } : said[said.length - 1]?.from === "agent" ? { label: "Answered" } : { label: "Sent" }; };
  const resolvedOf = (n: number) => Boolean(thread()?.comments.find((comment) => comment.n === n)?.resolved);
  const standing = () => { const item = thread(); return !item ? "" : item.state === "handled" ? "Handled" : item.state === "taken" ? `${item.by ?? "A session"} is working on it` : item.by ? `Sent to ${item.by}` : "Saved: no session was listening"; };
  // Boxes are read once a frame: what is marked scrolls, resizes and animates under the marks.
  const [frame, setFrame] = createSignal(0);
  const [noteAt, setNoteAt] = createSignal<{ left: number; top: number } | null>(null);
  let layer: HTMLDivElement | undefined;
  let noteField: HTMLTextAreaElement | undefined;
  let textField: HTMLInputElement | undefined;
  let nextId = 1;
  let press: { x: number; y: number; shift: boolean } | null = null;
  let pointer = { x: -1, y: -1 };
  let widen = 0;

  // The mark: the hub keeps what it knows now, under an id the item is sent to.
  let marked = transport.mark(host.clientId()).catch(() => null);

  /** A screenshot has nothing under it to select: it is drawn and written on. */
  const onPage = (tool: Tool) => tool === "select" || tool === "quote";
  const show = (next: View) => { setView(next); if (next === "screenshot" && onPage(pointerTool()) && drawingTool) setPointerTool(drawingTool); };
  /** The bar's three: the app has the pointer, or the live page is annotated, or the screenshot is (taken now if there is none). */
  const look = (next: "use" | View) => {
    setCursor(null);
    setStroke(null);
    setQuoting(null);
    openNote(null);
    props.onMode(next === "use" ? "use" : "select");
    if (next === "screenshot" && !picture()) void take(true);
    else if (next !== "use") show(next);
  };
  /** The screenshot, with nothing of the tool in it; it is then what is looked at, and a comment of its own. */
  const take = async (go: boolean) => {
    if (!canCapture) return;
    setTaking(true);
    await frames(2);
    let capture: Capture | null = null;
    try { capture = await captureScreen(capturePage, false); setNoPicture(null); } catch (error) { setNoPicture(error instanceof Error ? error.message : String(error)); }
    const old = picture();
    if (old) URL.revokeObjectURL(old.url);
    setPicture(capture && { url: URL.createObjectURL(capture.blob), capture });
    if (capture) {
      if (go) show("screenshot");
      if (!selections.some((selection) => selection.whole)) setSelections((all) => [{ id: nextId++, elements: [], comment: "", on: "screenshot", whole: true }, ...all]);
    } else if (view() === "screenshot") setView("page");
    setTaking(false);
  };

  const select = () => props.mode === "select" && !sending() && !taking() && !alone();
  // A surface that draws its own places is told each one not yet sent among its margin's anchors, current while its note is open.
  if (!drawsPlaces) {
    const tell = unsentAnchors(host)[1];
    createEffect(() => tell(selections.flatMap((selection) => selection.place && !selection.sent ? [{ key: `${UNSENT}${selection.id}`, quote: selection.quote, under: selection.place.under, current: openId() === selection.id, resolved: false }] : [])));
    onCleanup(() => tell([]));
  }
  // Where the bar is drawn in the surface's own flow, in its tab order: a slot of the surface's row, or the ribbon's room at the head of the pane (MarkupRibbonRoom, the frame
  // the host gives), as tall as the ribbon's rows. With neither, it stands over the page in the layer.
  const home = () => { if (can.bar === "slot") return host.slot?.(); const framed = can.bar === "ribbon" ? host.frame?.() : null; return framed?.classList.contains("ui-markup-room") ? framed : null; };
  // A bar in the surface's own flow stands under the layer: while the layer has the pointer, the bar and what stands under it are cut out of the layer, so they are pressed as themselves.
  if (can.bar !== "foot") createEffect(() => {
    const slot = home(), over = layer;
    if (!slot || !over || !select()) return;
    const cut = () => { over.style.clipPath = `path(evenodd, "M0 0H${innerWidth}V${innerHeight}H0Z${[...slot.querySelectorAll(".ui-markup-rails, .ui-markup-under, .ui-markup-held")].map((part) => { const box = part.getBoundingClientRect(); return `M${box.left} ${box.top}H${box.right}V${box.bottom}H${box.left}Z`; }).join("")}")`; };
    const sized = new ResizeObserver(cut), parts = new MutationObserver(cut);
    sized.observe(slot); if (slot.parentElement) sized.observe(slot.parentElement); parts.observe(slot, { childList: true, subtree: true });
    window.addEventListener("resize", cut); window.addEventListener("transitionend", cut, true);
    cut();
    onCleanup(() => { sized.disconnect(); parts.disconnect(); window.removeEventListener("resize", cut); window.removeEventListener("transitionend", cut, true); over.style.clipPath = ""; });
  });
  const open = () => selections.find((selection) => selection.id === openId()) ?? null;
  /** A comment about a place has its note beside the place while it is written; the others are written in the stack. */
  const floats = (selection: Selection | null) => Boolean(selection && !selection.general && !selection.whole);
  // Where sent comments stand in the host's margin, one written and not yet sent stands beside what it is about too, never in the corner.
  const inline = can.sent === "margin";
  const stands = (selection: Selection) => inline && floats(selection) && !selection.sent && selection.id !== openId();
  const [standsAt, setStandingAt] = createSignal<Record<number, { left: number; top: number; width?: number }>>({});
  /** Where the margin's column last put each, by id: read on the next frame. */
  const columned: Record<number, { left: number; top: number; width: number }> = {};
  const numbered = () => selections.filter((selection) => !selection.whole);
  // What has gone keeps the number it went under; the rest are numbered after.
  const unsent = () => numbered().filter((selection) => !selection.sent);
  const tagOf = (selection: Selection) => selection.whole ? "" : String(selection.sent ?? lastSent() + unsent().indexOf(selection) + 1);
  const openCard = (selection: Selection) => selection.sent ? startReply(selection.sent) : openNote(selection.id);
  // The margin's cards are not the tool's: they keep their own keys and presses. What a host draws of the tool's own outside it (Send in a pane's header) says so with `data-markup-own`.
  // A menu that stands open is heard before the tool: a press in it is its own, a press outside it or Escape shuts it and does nothing else.
  const MENUS = "[data-slot='ui-menu-content'], [data-slot='ui-menu-sub-content']";
  const own = (target: EventTarget | null) => target instanceof Element && Boolean(target.closest(".ui-markup-note, .ui-markup-bar, .ui-markup-ask, .ui-markup-tag[data-press], .ui-markup-text[data-editable], [data-markup-own]")) && !target.closest(".ui-markup-margin");
  /** A comment about pieces as they are, not about what was drawn or text selected over them. */
  const ofPieces = (selection: Selection) => !selection.drawings && !selection.place;
  const chosenBy = (element: Element) => selections.find((selection) => ofPieces(selection) && selection.on === showing() && selection.elements.includes(element)) ?? null;
  // A place out of view stands where it was last seen.
  const lastBoxes = new WeakMap<MarkupPlace, MarkupBox[]>();
  const boxesOf = (place: MarkupPlace) => { const now = place.boxes(); if (now.length) lastBoxes.set(place, now); return now.length ? now : lastBoxes.get(place) ?? []; };
  const linesNow = (place: MarkupPlace) => { frame(); return boxesOf(place); };
  const box = (elements: Element[]) => { frame(); return boxOf(elements); };
  /** How far a comment's pieces have gone since it was drawn on the live page; a picture's do not move. */
  const shiftOf = (selection: Selection) => {
    frame();
    if (!selection.from || selection.on === "screenshot" || !selection.elements.every((element) => element.isConnected)) return { x: 0, y: 0 };
    const now = boxOf(selection.elements);
    return { x: now.left - selection.from.left, y: now.top - selection.from.top };
  };
  const extent = (selection: Selection): MarkupBox => {
    if (selection.place) { const lines = linesNow(selection.place); return lines.length ? around(lines) : selection.elements.length ? boxOf(selection.elements) : { left: 0, top: 0, width: 0, height: 0 }; }
    if (!selection.drawings?.length) return boxOf(selection.elements);
    const drawn = around(selection.drawings.map(drawnBox)), shift = shiftOf(selection);
    return { ...drawn, left: drawn.left + shift.x, top: drawn.top + shift.y };
  };
  /** The part of the page a comment's own picture shows: its marks, what a drag went round, and a margin. */
  const areaOf = (selection: Selection): MarkupBox => {
    const marks = extent(selection), reach = selection.reach ?? { left: 0, top: 0, width: 0, height: 0 };
    const left = Math.max(0, Math.min(marks.left, marks.left - reach.left) - CROP_MARGIN), top = Math.max(0, Math.min(marks.top, marks.top - reach.top) - CROP_MARGIN);
    const right = Math.min(innerWidth, Math.max(marks.left + marks.width, marks.left - reach.left + marks.width + reach.width) + CROP_MARGIN), bottom = Math.min(innerHeight, Math.max(marks.top + marks.height, marks.top - reach.top + marks.height + reach.height) + CROP_MARGIN);
    return { left: Math.round(left), top: Math.round(top), width: Math.round(right - left), height: Math.round(bottom - top) };
  };
  /** On a surface with a margin a quote is what its card is about, said in its own words: no number or piece name heads it. */
  const headOf = (selection: Selection) => !(inline && selection.quote);
  const titleOf = (selection: Selection) => selection.whole ? WHOLE : selection.general ? GENERAL : selection.place?.label ? selection.place.label : selection.place && !selection.elements.length ? "Text" : selection.quote ? `Text in ${nameOf(selection.elements)}`
    : selection.drawings ? (selection.drawings.length > 1 ? `${selection.drawings.length} drawings` : inline ? DRAWN[selection.drawings[0]!.kind] : `${DRAWN[selection.drawings[0]!.kind]} over ${nameOf(selection.elements)}`) : nameOf(selection.elements);

  const aim = () => {
    let target = pieceRoot(under(pointer.x, pointer.y));
    for (let step = 0; target && step < widen; step++) {
      const outer = pieceRoot(target.parentElement);
      if (!outer) { widen = step; break; }
      target = outer;
    }
    setCursor(target);
  };

  /** A comment made on the picture shows, shut, that part of the picture with its marks drawn in. */
  const preview = async (id: number) => {
    const selection = selections.find((candidate) => candidate.id === id), shot = picture();
    if (!selection || !shot || !layer || selection.on !== "screenshot" || !floats(selection)) return;
    const line = getComputedStyle(layer), type = getComputedStyle(layer.querySelector(".ui-markup-text") ?? layer);
    const blob = await previewOf(shot.capture, areaOf(selection), { outline: selection.drawings ? undefined : extent(selection), drawings: (selection.drawings ?? []).map((drawing) => ({ ...drawing, colour: colourOf(drawing.ink), ...lineOf(drawing) })) },
      { stroke: colourOf("plain"), width: parseFloat(line.strokeWidth) || 1, font: `${type.fontWeight} ${type.fontSize} ${type.fontFamily}` }).catch(() => null);
    if (blob) setSelections((candidate) => candidate.id === id, "preview", (old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
  };
  /** Opening another note, or none, is Done for the one that was open. */
  const openNote = (id: number | null) => {
    const was = openId();
    setNoteAt(null);
    setOpenId(id);
    if (was !== null && was !== id) void preview(was);
    if (id !== null) { setReplyTo(undefined); queueMicrotask(() => noteField?.focus({ preventScroll: true })); }
    // With "Send now", Done is Send for that comment, one at a time in the order they were finished.
    const done = live() && was !== null && was !== id ? selections.find((selection) => selection.id === was) : undefined;
    if (done && !done.sent && !done.whole && done.comment.trim()) posting = posting.then(() => send(done.id));
  };
  /** A place is a comment about it; the page's own text, about the piece it is in. */
  const addQuote = (place: MarkupPlace) => {
    const text = place.text.replace(/\s+/g, " ").trim().slice(0, QUOTE_CHARS), holder = place.element;
    if (!text) return;
    const id = nextId++;
    keep(); setSelections(selections.length, { id, elements: holder ? placed([pieceRoot(holder) || holder]) : [], comment: "", on: "page", place, quote: text });
    openNote(id);
  };
  /** Asked of `to` (unsaid: the one comments go to) about a place with its quote, or the whole of what is marked up as a general note, and sent at once as an item of its own: the ask box's, a sheet's Make chart.
   *  Until it is answered the box's place says so (`doing`), with Stop. */
  const request = async (place: MarkupPlace | null, words: string, as: { to?: string; doing?: string } = {}) => {
    const text = place?.text.replace(/\s+/g, " ").trim().slice(0, QUOTE_CHARS), to = as.to ?? agent()?.name ?? null;
    const asked: Selection = { id: nextId++, elements: [], comment: words, on: "page", ...(place ? { place, ...(text ? { quote: text } : {}) } : { general: true as const }) };
    const { result } = await deliver((await transport.mark(host.clientId())).id, [asked], undefined, 0, to, false);
    void host.sent?.();
    const handed = result.handed.to?.name ?? null;
    if (handed) setWorking({ item: result.id, label: as.doing ?? MARKUP_STATES.working }); else host.notify("sent", "Saved: no session was listening");
    return { key: `${result.id}/1`, to: handed };
  };
  /** The request out settled by the person, so it is asked no longer, and whoever is at work on it stopped. */
  const stopWork = () => { const out = working(); if (!out) return; setWorking(null); void Promise.allSettled([transport.resolve(out.item, 1, true), host.stop?.(`${out.item}/1`)]).then(() => void host.sent?.()); };
  // Followed until it is answered, as its margin card is: settled, its item handled, the last word on it the agent's, or the agent at work on it no longer.
  createEffect(() => {
    const out = working();
    if (!out) return;
    let began = false;
    const following = setInterval(() => void transport.thread(out.item).then((thread) => {
      const comment = thread.comments[0], ended = began && !comment?.working;
      began ||= Boolean(comment?.working);
      if (working() === out && (ended || thread.state === "handled" || comment?.resolved || thread.messages.filter((message) => message.n === 1 || message.n === null).at(-1)?.from === "agent")) setWorking(null);
    }, () => {}), WAITING_EVERY_MS);
    onCleanup(() => clearInterval(following));
  });
  /** The ask box opened by the tools, about `place` as it is now (it is read before the box takes the keyboard). */
  const openAsk = (place: MarkupPlace | null, to?: string) => { const name = to ?? agent()?.name; if (!name) return host.notify("failed", "No agent is listening"); look("use"); setAsking({ place, name, back: document.activeElement }); };
  const shutAsk = (refocus?: boolean) => { const back = asking()?.back; setAsking(null); if (!refocus) return; if (back instanceof HTMLElement && back.isConnected) back.focus({ preventScroll: true }); else host.margin?.focus?.(); };
  const add = (elements: Element[], drag?: MarkupBox) => {
    const id = nextId++;
    const held = boxOf(elements);
    const reach = drag && { left: held.left - drag.left, top: held.top - drag.top, width: drag.width - held.width, height: drag.height - held.height };
    keep(); setSelections(selections.length, { id, elements: placed(elements), comment: "", on: showing(), reach });
    openNote(id);
  };
  const piecesUnder = (drawing: Drawing): Element[] => {
    const head = ends(drawing)[1];
    const over = lined(drawing) ? drawing.points.map((point) => pieceRoot(under(point[0], point[1]))) : drawing.kind === "box" ? piecesWithin(drawnBox(drawing)) : [pieceRoot(under(head[0], head[1]))];
    // A piece that holds another of them (the list a line's rows are in) is only where the line passed between them.
    return [...new Set(over.filter((element): element is Element => Boolean(element)))].filter((element, _, all) => !all.some((other) => other !== element && element.contains(other)));
  };
  /** What was drawn joins the comment being written when that one is of drawings, so several make one comment; else it starts one. A drawing too small to see is a slip of the hand. */
  const draw = (drawing: Drawing): number | null => {
    const drawn = drawnBox(drawing);
    if (drawing.kind !== "text" && Math.hypot(drawn.width, drawn.height) <= DRAG_SLOP) return null;
    const over = piecesUnder(drawing), current = open();
    if (current?.drawings && current.on === showing()) {
      const shift = shiftOf(current), elements = placed([...new Set([...current.elements, ...over])]), from = boxOf(elements);
      keep();
      setSelections((candidate) => candidate.id === current.id, produce((draft) => {
        // What was drawn before is set down where it now shows, so all of it follows the pieces from here.
        for (const earlier of draft.drawings!) earlier.points = earlier.points.map((point) => [point[0] + shift.x, point[1] + shift.y] as const);
        draft.drawings!.push(drawing);
        draft.elements = elements;
        draft.from = { left: from.left, top: from.top };
      }));
      return current.id;
    }
    const elements = placed(over.length ? over : [under(drawn.left + drawn.width / 2, drawn.top + drawn.height / 2) ?? document.body]);
    const from = boxOf(elements), id = nextId++;
    keep(); setSelections(selections.length, { id, elements, comment: "", on: showing(), drawings: [drawing], from: { left: from.left, top: from.top } });
    return id;
  };
  // What Undo goes back to: the comments not yet sent, as they were before each change to what is marked. Their words are not part of it.
  const history: Selection[][] = [], undone: Selection[][] = [];
  const [undoable, setUndoable] = createSignal(0), [redoable, setRedoable] = createSignal(0);
  const fixed = (selection: Selection) => Boolean(selection.sent || selection.whole);
  const asNow = () => unwrap(selections).filter((selection) => !fixed(selection)).map((selection) => ({ ...selection, elements: [...selection.elements], drawings: selection.drawings?.map((drawing) => ({ ...drawing })), preview: undefined }));
  const counted = () => { setUndoable(history.length); setRedoable(undone.length); };
  /** Before a change: it can be gone back from, and what was undone before it can no longer be done again. */
  const keep = () => { history.push(asNow()); undone.length = 0; counted(); setMarkedLast(true); };
  /** Whether the last thing done was a mark, not the host's own (typing, or one of its tools): the bar's Undo and Redo step Markup's history then, else the host's (where it has one). */
  const [markedLast, setMarkedLast] = createSignal(false);
  const surface = host.history;
  const stepsOwn = (own: number, theirs?: () => boolean) => Boolean(own) && (markedLast() || !theirs?.());
  // Where the surface has modes, the pair steps what its mode makes: its own writing while editing, and marks with what is written as suggestions while reviewing.
  const reviewing = () => host.tools?.().find((tool) => tool.mode === "review")?.active ?? true;
  const undoAny = () => reviewing() && stepsOwn(undoable(), surface?.canUndo) ? undo() : void surface?.undo();
  const redoAny = () => reviewing() && stepsOwn(redoable(), surface?.canRedo) ? redo() : void surface?.redo();
  // The surface's steps are listed only where its history is what the pair steps.
  const surfaceSteps = (back: boolean) => reviewing() && stepsOwn(back ? undoable() : redoable(), back ? surface?.canUndo : surface?.canRedo) ? undefined : surface?.steps?.()[back ? "undo" : "redo"];
  const remove = (id: number) => {
    keep();
    const preview = selections.find((selection) => selection.id === id)?.preview;
    if (preview) URL.revokeObjectURL(preview);
    setSelections((all) => all.filter((selection) => selection.id !== id));
    if (openId() === id) setOpenId(null);
  };
  // By its place: what the store hands back is not the same object it was given.
  const erase = (selection: Selection, at: number) => selection.drawings!.length === 1 ? remove(selection.id) : (keep(), setSelections((candidate) => candidate.id === selection.id, "drawings", (all) => all!.filter((_, kept) => kept !== at)));
  /** The eraser takes what it touches of what is drawn on what is looked at; a comment with nothing left drawn goes with it. */
  const eraseAt = (x: number, y: number) => {
    for (const selection of [...selections]) {
      if (!selection.drawings || selection.sent || selection.on !== showing()) continue;
      const shift = shiftOf(selection), hit = selection.drawings.findIndex((drawing) => touches(drawing, x - shift.x, y - shift.y));
      if (hit >= 0) erase(selection, hit);
    }
  };
  /** The last thing drawn for the comment being written, else the last comment. */
  /** Back to how the comments were, from one pile to the other: Undo from what was, Redo from what was undone. */
  const step = (from: Selection[][], to: Selection[][]) => {
    const back = from.pop();
    if (!back) return;
    to.push(asNow());
    counted();
    const now = unwrap(selections), words = new Map(now.map((selection) => [selection.id, selection.comment]));
    for (const selection of now) if (selection.preview && !fixed(selection)) URL.revokeObjectURL(selection.preview);
    // What has gone since stays gone to the agent as it went; what is written stays written.
    const stays = now.filter(fixed), gone = new Set(stays.map((selection) => selection.id));
    const again = back.filter((selection) => !gone.has(selection.id)).map((selection) => ({ ...selection, comment: words.get(selection.id) ?? selection.comment }));
    setSelections([...stays, ...again]);
    if (!selections.some((selection) => selection.id === openId())) { setOpenId(null); setNoteAt(null); }
    for (const selection of again) void preview(selection.id);
  };
  const undo = () => step(history, undone), redo = () => step(undone, history);
  /** Words left empty are not a drawing; a comment of nothing is not a comment. */
  const textDone = (id: number, at: number) => {
    const selection = selections.find((candidate) => candidate.id === id), drawing = selection?.drawings?.[at];
    if (!selection || !drawing || drawing.kind !== "text" || drawing.text?.trim()) return;
    erase(selection, at);
  };
  const toggleIn = (selection: Selection, element: Element) => (keep(), setSelections)((candidate) => candidate.id === selection.id, "elements", (elements) =>
    elements.includes(element) ? (elements.length > 1 ? elements.filter((kept) => kept !== element) : elements) : placed([...elements, element]));

  const choose = (shift: boolean) => {
    const target = cursor();
    if (!target) return openNote(null);
    const current = open();
    if (shift && current && ofPieces(current) && floats(current)) return toggleIn(current, target);
    const existing = chosenBy(target);
    if (existing) return openNote(existing.id);
    add([target]);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!select() || (own(event.target) && !press)) return;
    if (pointer.x !== event.clientX || pointer.y !== event.clientY) { if (under(event.clientX, event.clientY) !== under(pointer.x, pointer.y)) widen = 0; pointer = { x: event.clientX, y: event.clientY }; }
    const drawn = stroke();
    if (pointerTool() === "erase") { setCursor(null); if (press) eraseAt(event.clientX, event.clientY); }
    else if (pointerTool() === "quote") { const place = press && quoteFrom && placeAt(quoteFrom, { x: event.clientX, y: event.clientY }); if (place) setQuoting(place); }
    else if (drawn) {
      const last = drawn.points[drawn.points.length - 1]!, here: MarkupPoint = [event.clientX, event.clientY];
      if (!lined(drawn)) setStroke({ kind: drawn.kind, points: [drawn.points[0]!, here] });
      else if (Math.hypot(here[0] - last[0], here[1] - last[1]) >= PEN_STEP) setStroke({ kind: drawn.kind, points: [...drawn.points, here] });
    } else if (pointerTool() !== "select") setCursor(null);
    else if (press && (marquee() || Math.hypot(event.clientX - press.x, event.clientY - press.y) > DRAG_SLOP)) {
      setCursor(null);
      setMarquee({ left: Math.min(press.x, event.clientX), top: Math.min(press.y, event.clientY), width: Math.abs(event.clientX - press.x), height: Math.abs(event.clientY - press.y) });
    } else aim();
  };
  /** Another general note; one still empty is opened instead. */
  const note = () => {
    const empty = selections.find((selection) => selection.general && !selection.comment.trim());
    if (empty) return openNote(empty.id);
    const id = nextId++;
    keep(); setSelections(selections.length, { id, elements: [], comment: "", on: "page", general: true });
    openNote(id);
  };
  const onPointerDown = (event: PointerEvent) => {
    if (!select() || own(event.target) || event.button !== 0) return;
    // A press off the ink picker shuts it, and does nothing else.
    // A finger arrives with no move before it: what it is on is found now.
    pointer = { x: event.clientX, y: event.clientY };
    const tool = pointerTool();
    if (tool === "text") {
      // Words go where the press was, written there.
      const id = draw({ kind: "text", points: [[event.clientX, event.clientY]], ink: ink(), font: textSize(), text: "" });
      setNoteAt(null);
      setOpenId(id);
      return queueMicrotask(() => {
        textField?.focus({ preventScroll: true });
        // Its room is known before a word is written, so the comment's note stands clear of it.
        const size = textField && { width: textField.offsetWidth, height: textField.offsetHeight }, at = (open()?.drawings?.length ?? 0) - 1;
        if (size && at >= 0) setSelections((candidate) => candidate.id === id, "drawings", at, "size", size);
      });
    }
    if (tool === "erase") { setCursor(null); press = { x: event.clientX, y: event.clientY, shift: false }; return eraseAt(event.clientX, event.clientY); }
    if (tool === "quote") { setCursor(null); quoteFrom = { x: event.clientX, y: event.clientY }; press = { ...quoteFrom, shift: false }; return; }
    if (tool === "select") aim();
    press = { x: event.clientX, y: event.clientY, shift: event.shiftKey };
    if (tool !== "select") { setCursor(null); setStroke({ kind: tool === "shape" ? shape() : tool, points: [[event.clientX, event.clientY]] }); }
  };
  const onPointerUp = () => {
    if (!press || !select()) return;
    if (pointerTool() === "erase") { press = null; return; }
    if (pointerTool() === "quote") {
      const place = quoting() ?? (quoteFrom && placeAt(quoteFrom, null));
      press = quoteFrom = null;
      setQuoting(null);
      if (place) addQuote(place);
      return;
    }
    const drawn = stroke();
    if (drawn) {
      press = null;
      setStroke(null);
      const id = draw({ ...drawn, ink: ink(), weight: weight() });
      if (id !== null && id !== openId()) openNote(id);
      return;
    }
    const drag = marquee();
    const shift = press.shift;
    const gathered = aimed();
    press = null;
    setMarquee(null);
    if (!drag) return choose(shift);
    const current = open();
    if (!gathered.length) return;
    if (shift && current && ofPieces(current) && floats(current)) { keep(); setSelections((candidate) => candidate.id === current.id, "elements", (elements) => placed([...new Set([...elements, ...gathered])])); }
    else add(gathered, drag);
  };
  /** A finger leaves no pointer behind to mark, and a press the system took over (a scroll, a call) chose nothing. */
  const onPointerGone = (event: PointerEvent) => {
    if (event.type === "pointercancel") { press = quoteFrom = null; setMarquee(null); setStroke(null); setQuoting(null); }
    if (event.pointerType !== "mouse") setCursor(null);
  };
  // Nothing under the layer is pressed, and nothing that listens for a press outside itself (a menu, a dialog) hears one.
  const swallow = (event: Event) => {
    // A drag that began on the page is the layer's to its end, over the tool's own note or bar too.
    if (!select() || (own(event.target) && !press)) return;
    if (!press && document.querySelector(MENUS)) return;
    // The layer lies over the host's own controls too: a press on one of the tool's that the host draws under it (Send in a pane's header) is that control's.
    if (event.type === "pointerdown" && !press) {
      const under = document.elementsFromPoint((event as PointerEvent).clientX, (event as PointerEvent).clientY).map((element) => element.closest<HTMLElement>("[data-markup-own]")).find(Boolean);
      if (under) { event.stopImmediatePropagation(); event.preventDefault(); return under.click(); }
    }
    event.stopImmediatePropagation();
    // Touch events are only kept from the app (its swipes would answer a drag); the pointer events they come with do the work.
    if (event.type.startsWith("touch")) return;
    if (event.type !== "pointermove" && event.type !== "wheel") event.preventDefault();
    if (event.type === "pointermove") onPointerMove(event as PointerEvent);
    else if (event.type === "pointerdown") onPointerDown(event as PointerEvent);
    else if (event.type === "pointerup") { onPointerUp(); onPointerGone(event as PointerEvent); }
    else if (event.type === "pointercancel") onPointerGone(event as PointerEvent);
    // The picture stays as it was: it would not follow a scroll.
    else if (event.type === "wheel" && showing() === "page") scrollUnder(event as WheelEvent);
  };
  const scrollUnder = (event: WheelEvent) => {
    for (let node = under(event.clientX, event.clientY); node; node = node.parentElement) {
      const style = getComputedStyle(node);
      const y = /auto|scroll/.test(style.overflowY) && node.scrollHeight > node.clientHeight, x = /auto|scroll/.test(style.overflowX) && node.scrollWidth > node.clientWidth;
      if ((y && event.deltaY) || (x && event.deltaX)) { node.scrollBy({ left: x ? event.deltaX : 0, top: y ? event.deltaY : 0 }); return; }
    }
  };
  // Focus going into the tool's own note (or leaving something for it) is not focus leaving a menu or a dialog: neither hears of it, so neither shuts nor takes it back.
  const typed = (event: Event) => { if (!own(event.target)) setMarkedLast(false); };
  const quietFocus = (event: FocusEvent) => { if (own(event.type === "focusout" ? event.relatedTarget : event.target)) event.stopImmediatePropagation(); };

  const onKeyDown = (event: KeyboardEvent) => {
    if (sending() || props.hidden) return;
    // The ask field keeps every key of its own (it sends on Enter, recalls on ArrowUp).
    if (event.target instanceof Element && event.target.closest(".ui-markup-ask")) return;
    // Escape shuts one thing a press, the innermost first: a line of inks or a colour picker open under the bars has it before a comment or the tool (MarkupBar shuts it).
    if (event.key === "Escape" && document.querySelector(".ui-markup-under, .ui-markup-picker")) return;
    // Not from a margin card's field, where Ctrl Enter is its Reply.
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && canSend() && !(event.target instanceof Element && event.target.closest(".ui-markup-margin"))) { event.preventDefault(); event.stopImmediatePropagation(); return void send(); }
    if (own(event.target) && (event.target instanceof HTMLTextAreaElement || event.target instanceof HTMLInputElement)) {
      // The tool's own fields keep their keys; the app's shortcuts do not run on them.
      event.stopImmediatePropagation();
      if (event.target.closest(".ui-colour")) return;
      if (event.key !== "Escape" && (event.key !== "Enter" || event.shiftKey)) return;
      event.preventDefault();
      // Words on the page are followed by the comment about them; the comment's Enter is Done.
      if (event.target instanceof HTMLInputElement) noteField?.focus({ preventScroll: true });
      // Done or Escape gives the keyboard back to the surface (a sheet's grid), not the page.
      else if (replyTo() === undefined) { openNote(null); host.margin?.focus?.(); }
      else if (event.key === "Enter") void answer();
      else setReplyTo(undefined);
      return;
    }
    const handled = () => { event.preventDefault(); event.stopImmediatePropagation(); };
    if (select() && (event.ctrlKey || event.metaKey) && !event.altKey && (event.key.toLowerCase() === "z" || event.key.toLowerCase() === "y")) {
      const again = event.shiftKey || event.key.toLowerCase() === "y";
      if (again ? redoable() : undoable()) { handled(); return again ? redo() : undo(); }
    }
    if (!select() || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key.toLowerCase() === "n" && offered("note")) { handled(); return note(); }
    if (event.key.toLowerCase() === "c" && can.inks) { handled(); return void setInk(INKS[(INKS.indexOf(ink()) + 1) % INKS.length]!); }
    const picked = DRAW_KEYS[event.key.toLowerCase()];
    if (picked && offered(picked)) { handled(); setCursor(null); if (!onPage(picked) || view() === "page") setPointerTool(picked); const shaped = SHAPE_KEYS[event.key.toLowerCase()]; if (shaped) setShape(shaped); return; }
    if (event.key === "Escape" && document.querySelector(MENUS)) return;
    if (event.key === "Escape") { handled(); if (openId() !== null) openNote(null); else props.onClose(); }
    else if (event.key === "ArrowUp") { handled(); widen += 1; aim(); }
    else if (event.key === "ArrowDown") { handled(); widen = Math.max(0, widen - 1); aim(); }
    else if (event.key === "Enter") { handled(); choose(event.shiftKey); }
  };

  // Heard after the surface, and only in its pane: Escape stops the request out where nothing nearer took it, and the ask key opens the box where the surface has no ask of its own (a site).
  const later = (event: KeyboardEvent) => {
    // The two keys are tested first: the page is searched for an open menu on every key typed otherwise.
    const stop = event.key === "Escape" && working(), ask = (event.ctrlKey || event.metaKey) && event.altKey && event.code === "KeyM" && can.bar !== "foot" && can.listeners;
    if (!stop && !ask) return;
    const framed = host.frame?.(), pane = framed?.classList.contains("ui-markup-room") ? framed.parentElement : framed, target = event.target as Node;
    if (event.defaultPrevented || props.hidden || asking() || document.querySelector(`${MENUS}, [role='dialog']`) || !(layer?.contains(target) || pane?.contains(target))) return;
    event.preventDefault();
    if (stop) stopWork(); else openAsk(host.place?.() ?? null);
  };
  const POINTER_EVENTS = ["pointermove", "pointerdown", "pointerup", "pointercancel", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "wheel", "touchstart", "touchmove", "touchend", "touchcancel"] as const;
  onMount(() => {
    // The moment is kept in case it is wanted; the tool opens on the live page all the same.
    if (atOpen) void take(false);
    host.asks?.({ names: () => (waiters.latest ?? []).map((waiter) => waiter.name), listeners: () => waiters.latest ?? [], comment: (place) => addQuote(place), ask: openAsk, request, unsent: () => sending() ? 0 : selections.filter((selection) => !selection.sent && selection.comment.trim()).length, send: () => void send(), to: () => agent()?.name ?? null, hand: handTo });
    onCleanup(() => host.asks?.(null));
    for (const type of POINTER_EVENTS) window.addEventListener(type, swallow, { capture: true, passive: false });
    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keydown", later);
    window.addEventListener("beforeinput", typed, { capture: true });
    for (const type of ["focusin", "focusout"] as const) window.addEventListener(type, quietFocus, { capture: true });
    // With nothing marked and no stack of notes, a frame after the first reads and places nothing: the tool stands open through all the typing in a paper.
    let rested = false, stacks: HTMLCollectionOf<Element> | undefined;
    let handle = requestAnimationFrame(function tick() {
      const none = !selections.length && !quoting() && !asking() && !working() && !((stacks ??= layer?.getElementsByClassName("ui-markup-notes"))?.length);
      if (none && rested) { handle = requestAnimationFrame(tick); return; }
      rested = none;
      // Only marks read the frame: with none drawn, nothing is told a frame passed.
      if (selections.length || quoting() || asking()?.place) setFrame((value) => value + 1);
      // What the app redrew is found again where it was.
      for (const selection of selections) selection.elements.forEach((element, at) => {
        if (element.isConnected) return;
        const place = places.get(element), found = place && again(place);
        if (!found || selection.elements.includes(found)) return;
        places.set(found, place);
        setSelections((candidate) => candidate.id === selection.id, "elements", at, found);
      });
      // The notes stand over the bar where the window has no room for both side by side.
      const notes = layer?.querySelector(".ui-markup-notes")?.getBoundingClientRect();
      const under = notes ? [...layer!.querySelectorAll(".ui-markup-bar")].map((rail) => rail.getBoundingClientRect()).filter((rail) => rail.right > notes.left) : [];
      const lift = under.length ? Math.max(...under.map((rail) => rail.bottom)) - Math.min(...under.map((rail) => rail.top)) : 0;
      if (lift !== barLift()) setBarLift(lift);
      // Those waiting to be sent: in the margin's column with the sent ones, as one, where the host has it beside the text; else at the edge of the piece each is about,
      // at the height of its marks, one under another where they would cross.
      if (inline) {
        let foot = 0, moved = false;
        const fallback: Record<number, { left: number; top: number }> = {}, column = marginColumn(host), keys = new Set<string>();
        for (const waiting of selections.filter(stands).map((one) => ({ one, marks: extent(one) })).sort((a, b) => a.marks.top - b.marks.top)) {
          const key = `${UNSENT}${waiting.one.id}`, card = layer?.querySelector<HTMLElement>(`.ui-markup-note[data-key="${key}"]`), width = card?.offsetWidth ?? 0, height = card?.offsetHeight ?? 0, edge = waiting.one.elements.length ? boxOf(waiting.one.elements) : waiting.marks;
          const left = Math.max(NOTE_GAP, Math.min(edge.left + edge.width + NOTE_GAP, innerWidth - width - NOTE_GAP)), top = Math.max(waiting.marks.top, foot);
          fallback[waiting.one.id] = { left, top };
          foot = top + height + NOTE_GAP;
          if (!column) continue;
          keys.add(key);
          const was = column.waiting.get(key);
          if (was?.want !== waiting.marks.top || was.height !== height) { moved = true; column.waiting.set(key, { want: waiting.marks.top, height, at: (place) => { if (place) columned[waiting.one.id] = place; else delete columned[waiting.one.id]; } }); }
        }
        if (column) for (const key of column.waiting.keys()) if (!keys.has(key)) { column.waiting.delete(key); delete columned[+key.slice(UNSENT.length)]; moved = true; }
        // Laid out now, so a card follows its place in the frame the place moves.
        if (moved) column?.lay();
        const next: Record<number, { left: number; top: number; width?: number }> = {};
        for (const id of Object.keys(fallback)) next[+id] = columned[+id] ?? fallback[+id]!;
        const now = standsAt(), ids = Object.keys(next);
        if (ids.length !== Object.keys(now).length || ids.some((id) => now[+id]?.left !== next[+id]!.left || now[+id]?.top !== next[+id]!.top || now[+id]?.width !== next[+id]!.width)) setStandingAt(next);
      }
      // The ask box stands by the tools, as wide as they are: under a ribbon, over a foot bar; kept inside the window.
      const box = (asking() || working()) && layer?.querySelector<HTMLElement>(".ui-markup-ask"), rails = box && (home() ?? layer)?.querySelector(".ui-markup-rails");
      const sets = rails ? [...rails.querySelectorAll(":scope > [data-set], :scope > .ui-markup-sets > .ui-markup-bar")].map((set) => set.getBoundingClientRect()) : [];
      if (box && rails && sets.length) {
        const tools = around(sets.map((set) => ({ left: set.left, top: set.top, width: set.width, height: set.height }))), gap = parseFloat(getComputedStyle(rails).rowGap) || 0, width = Math.max(tools.width, box.offsetWidth);
        const next = { left: `${Math.round(Math.max(gap, Math.min(tools.left, innerWidth - width - gap)))}px`, width: `${Math.round(tools.width)}px`, ...(can.bar === "foot" ? { bottom: `${Math.round(innerHeight - tools.top + gap)}px` } : { top: `${Math.round(tools.top + tools.height + gap)}px` }) };
        if (JSON.stringify(next) !== JSON.stringify(askAt())) setAskAt(next);
      }
      // The note being written sits beside what it is about: to its right, else its left, else under or over it.
      const selection = open(), note = layer?.querySelector<HTMLElement>(".ui-markup-note[data-float]");
      if (selection && note) {
        const marks = extent(selection), width = note.offsetWidth, height = note.offsetHeight;
        const fits = (left: number) => left >= NOTE_GAP && left + width <= innerWidth - NOTE_GAP;
        const right = marks.left + marks.width + NOTE_GAP, leftSide = marks.left - width - NOTE_GAP;
        const beside = fits(right) ? right : fits(leftSide) ? leftSide : null;
        const clampX = (value: number) => Math.max(NOTE_GAP, Math.min(value, innerWidth - width - NOTE_GAP)), clampY = (value: number) => Math.max(NOTE_GAP, Math.min(value, innerHeight - height - NOTE_GAP));
        const below = marks.top + marks.height + NOTE_GAP;
        const next = beside !== null ? { left: beside, top: clampY(marks.top) } : { left: clampX(marks.left), top: below + height <= innerHeight - NOTE_GAP ? below : clampY(marks.top - height - NOTE_GAP) };
        if (noteAt()?.left !== next.left || noteAt()?.top !== next.top) setNoteAt(next);
      }
      handle = requestAnimationFrame(tick);
    });
    onCleanup(() => cancelAnimationFrame(handle));
    const polling = setInterval(() => { if (can.listeners) void askWaiters(); if (cornered && (!thread() || listing())) void askEarlier(); }, WAITING_EVERY_MS);
    onCleanup(() => clearInterval(polling));
    // The bar is kept on the frame's foot by its insets from the window's edges (markup.css reads them). A frame can move
    // without changing size (a pane sliding in, two panes swapped), which no observer tells: it is looked at again when
    // any motion on the page ends, and each frame until it has held still for a while after the tool opens.
    const framed = host.frame?.();
    if (framed && layer) {
      let last = "", still = 0, settling = 0;
      // While the frame moves the bar is out, so it is not followed (a read each frame would lay the page out mid-frame): it is placed once the frame stops.
      const place = () => { if (props.moving) return false; const box = framed.getBoundingClientRect(), now = `${box.left}px ${innerWidth - box.right}px ${box.top}px`; if (now === last) return false; last = now; layer!.style.setProperty("--markup-frame-top", `${box.top}px`); layer!.style.setProperty("--markup-frame-left", `${box.left}px`); layer!.style.setProperty("--markup-frame-right", `${innerWidth - box.right}px`); return true; };
      const settle = () => { still = place() ? 0 : still + 1; settling = still < 30 ? requestAnimationFrame(settle) : 0; };
      const moved = () => { place(); if (!settling) { still = 0; settle(); } };
      const sized = new ResizeObserver(moved);
      sized.observe(framed);
      const ended = () => void place();
      window.addEventListener("resize", moved);
      for (const event of ["transitionend", "animationend"]) window.addEventListener(event, ended, true);
      settle();
      createEffect(on(() => props.moving, (moving) => { if (!moving) moved(); }, { defer: true }));
      onCleanup(() => { sized.disconnect(); cancelAnimationFrame(settling); window.removeEventListener("resize", moved); for (const event of ["transitionend", "animationend"]) window.removeEventListener(event, ended, true); });
    }
  });
  onCleanup(() => {
    for (const type of POINTER_EVENTS) window.removeEventListener(type, swallow, { capture: true });
    window.removeEventListener("keydown", onKeyDown, { capture: true });
    window.removeEventListener("keydown", later);
    window.removeEventListener("beforeinput", typed, { capture: true });
    const column = marginColumn(host);
    if (column) { column.waiting.clear(); column.lay(); }
    for (const type of ["focusin", "focusout"] as const) window.removeEventListener(type, quietFocus, { capture: true });
    for (const url of [picture()?.url, ...selections.map((selection) => selection.preview)]) if (url) URL.revokeObjectURL(url);
    if (!sent) void marked.then((mark) => mark && transport.drop(mark.id).catch(() => {}));
  });
  let sent = false;

  const canSend = () => selections.some((selection) => !selection.sent && selection.comment.trim());
  const status = createMemo(() => {
    if (props.mode === "use") return touchOnly || !props.keys?.().length ? "Using the app" : `Using the app (${props.keys().join(" ")})`;
    const does = pointerTool() === "select" ? "press or drag" : pointerTool() === "quote" ? "drag across text, or press a word" : pointerTool() === "text" ? "press to write" : pointerTool() === "erase" ? "rub a drawing out" : "drag to draw";
    return does[0]!.toUpperCase() + does.slice(1);
  });

  /** A handled item takes no more: what is marked next starts another, and the comments that went to the old one leave with it (it is in the list of what was sent). */
  const startAfresh = () => {
    clearInterval(following);
    batch(() => { setSelections(unwrap(selections).filter((selection) => !selection.sent)); setLastSent(0); setThread(null); setReplyTo(undefined); });
    marked = transport.mark(host.clientId()).catch(() => null);
  };
  /** Comments as one item to `mark`, numbered from `base`, with their pictures. */
  async function deliver(mark: string, listed: Selection[], whole: Selection | undefined, base: number, to: string | null, live: boolean) {
    const numberOf = (index: number) => base + index + 1;
    // What each comment is, read before any capture so the boxes are the ones in the pictures.
    const comments: Array<Record<string, unknown> & { area: MarkupBox | null; on?: View }> = listed.map((selection, index) => {
      if (selection.general) return { n: numberOf(index), comment: selection.comment.trim(), kind: "note" as const, name: GENERAL, area: null };
      const members = selection.elements.map(describe);
      const marks = extent(selection), shift = shiftOf(selection), under = selection.place?.under ?? host.under?.(marks);
      const drawings = selection.drawings?.map((drawing) => {
        const every = Math.max(1, Math.ceil(drawing.points.length / SENT_POINTS));
        return { kind: drawing.kind, colour: drawing.ink, ...(drawing.kind === "text" ? { text: drawing.text ?? "", size: drawing.font ?? MARKUP_TEXT.rest } : { weight: drawing.weight ?? "medium" }), points: drawing.points.filter((_, at) => at % every === 0 || at === drawing.points.length - 1).map((point) => [Math.round(point[0] + shift.x), Math.round(point[1] + shift.y)]) };
      });
      // The comment's own box is the last word on where it is: a piece the app took off the page measures as nothing.
      return { ...(members.length > 1 ? { members } : members[0]), n: numberOf(index), on: selection.on, ...(drawings ? { drawings } : {}), ...(selection.quote ? { quote: selection.quote } : {}), ...(under ? { under } : {}), dragged: Boolean(selection.reach), area: areaOf(selection), comment: selection.comment.trim(), kind: members.length > 1 ? "group" as const : "component" as const, name: titleOf(selection),
        rect: { left: Math.round(marks.left), top: Math.round(marks.top), width: Math.round(marks.width), height: Math.round(marks.height) } };
    });
    if (whole) comments.push({ n: base + comments.length + 1, comment: whole.comment.trim(), kind: "note", name: WHOLE, area: null });
    // A picture of each thing looked at that has marks on it: the page as it was, the page as it is. The first is the item's screenshot;
    // each comment's own picture is cut from the one it was made on. Words alone need none.
    const marksOn = (on: View) => comments.some((entry) => entry.on === on);
    const shot = picture();
    const views = ([shot && (marksOn("screenshot") || whole) ? "screenshot" : null, marksOn("page") && !noPicture() && (Boolean(host.capturePage) || captureHeld()) ? "page" : null] as const).filter((on): on is View => on !== null);
    let first: { capture: Capture; of: View } | null = null, captureError: string | null = null;
    for (const of of views) {
      let capture: Capture | null = of === "screenshot" && !marksOn("screenshot") ? shot!.capture : null;
      if (!capture) {
        setShooting(of);
        setCapturing(true);
        try { capture = await captureScreen(capturePage); } catch (error) { captureError = error instanceof Error ? error.message : String(error); }
        setCapturing(false);
        setShooting(null);
      }
      if (!capture) continue;
      if (!first) { first = { capture, of }; await transport.picture(mark, capture.blob); }
      for (const [index, blob] of (await cropAreas(capture, comments.map((entry) => entry.on === of ? entry.area : null))).entries()) if (blob) await transport.picture(mark, blob, numberOf(index));
    }
    // A host that has to ask what is under a mark (a site in its frame) answers later: only that is waited for, and before Send.
    for (const entry of comments) if (entry.under instanceof Promise) { const found: unknown = await entry.under.catch(() => null); if (found) entry.under = found; else delete entry.under; }
    const result = await transport.send(mark, {
      comments, live, subject: host.subject?.(), to,
      screenshot: first ? { width: first.capture.width, height: first.capture.height, surface: first.capture.surface, outlined: true, of: first.of } : { missing: views.length ? captureError ?? "capture failed" : marksOn("page") ? noPicture() ?? "not taken: Send does not ask the browser to share its tab" : "text only" },
      client: { id: host.clientId(), userAgent: navigator.userAgent, url: location.pathname + location.search, viewport: { width: innerWidth, height: innerHeight, devicePixelRatio }, ...await host.client?.() },
    });
    const where = result.handed.to ? `Sent, and handed to ${result.handed.to.name}` : "Sent";
    return { result, count: comments.length, told: captureError ? `${where}, without a screenshot: ${captureError}` : where };
  }
  /** Sent comments the margin has from here, or that went as an item of their own: what Undo would bring back has gone with them. */
  const gone = (went: Selection[]) => {
    const ids = new Set(went.map((selection) => selection.id));
    setSelections((all) => all.filter((selection) => !ids.has(selection.id)));
    history.length = undone.length = 0; counted();
  };
  /** Every comment not yet sent; or the one that was just Done (`only`). What is sent in one sitting is one item, which grows; a comment for a listener of its own (`addressOf`) goes to that one, an item for each. */
  async function send(only?: number) {
    const one = only === undefined ? undefined : selections.find((selection) => selection.id === only);
    if (sending() || (only === undefined ? !canSend() : !one || Boolean(one.sent))) return;
    setSending(true);
    if (!one) openNote(null);
    setCursor(null);
    try {
      if (lastSent() && thread()?.state === "handled") startAfresh();
      const all = one ? [one] : unsent(), wholeOne = one ? undefined : selections.find((selection) => selection.whole && !selection.sent && selection.comment.trim());
      const addressed = new Map<string, Selection[]>();
      for (const selection of [...all, ...(wholeOne ? [wholeOne] : [])]) { const to = addressOf(selection); if (to) addressed.set(to, [...(addressed.get(to) ?? []), selection]); }
      for (const [to, group] of addressed) {
        const { told } = await deliver((await transport.mark(host.clientId())).id, group.filter((selection) => !selection.whole), group.find((selection) => selection.whole), 0, to, false);
        gone(group);
        if (cornered || !answered) host.notify("sent", told);
      }
      // Told now: what follows can fail, and these have gone.
      if (addressed.size && answered && !cornered) void host.sent?.();
      const named = new Set([...addressed.values()].flat()), listed = all.filter((selection) => !named.has(selection)), whole = wholeOne && !named.has(wholeOne) ? wholeOne : undefined;
      if (!listed.length && !whole) return answered ? cornered ? undefined : host.sent?.() : props.onClose();
      const mark = await marked ?? await transport.mark(host.clientId());
      const base = lastSent();
      const { result, count, told } = await deliver(mark.id, listed, whole, base, one || hand() ? agent()?.name ?? null : null, cornered);
      sent = true;
      if (answered && !cornered) {
        // The margin has them from here: each Send is an item of its own.
        gone([...listed, ...(whole ? [whole] : [])]);
        marked = transport.mark(host.clientId()).catch(() => null); sent = false;
        return host.sent?.();
      }
      // Each stays where it is, as a thread; the item's is followed while more is marked.
      batch(() => {
        listed.forEach((selection, index) => setSelections((candidate) => candidate.id === selection.id, "sent", base + index + 1));
        if (whole) setSelections((candidate) => candidate.id === whole.id, "sent", base + count);
        setLastSent(base + count);
      });
      if (!one || !answered) host.notify("sent", told);
      // One-way markup is done once it has gone.
      if (!answered) return props.onClose();
      if (!thread()) follow(result.id, false);
    } catch (error) {
      host.notify("failed", `Markup was not sent: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCapturing(false);
      setShooting(null);
      setSending(false);
    }
  }

  const write = (selection: Selection) => (value: string) => setSelections((candidate) => candidate.id === selection.id, produce((draft) => { draft.comment = value; }));
  const sourceLine = (selection: Selection) => selection.whole ? "The whole page, as it was when this was taken." : selection.general ? "About nothing on the page in particular." : selection.quote ? `“${selection.quote}”` : selection.elements.length === 1 ? sourceOf(selection.elements[0]!) : undefined;

  // The bar: over the page in the layer, or in the slot the surface gives in a row of its own.
  const bar = () => <MarkupBar out={props.moving} thin={can.thin} ribbon={can.bar !== "foot"} slot={can.bar === "slot" ? host.slot?.() ?? undefined : undefined} own={host.tools?.()} onOwn={() => setMarkedLast(false)} onAsk={can.bar !== "foot" && can.listeners ? () => openAsk(host.place?.() ?? null) : undefined} view={props.mode === "use" ? "use" : view()} screenshots={screenshots} onView={look} tools={can.tools} tool={pointerTool()} onNote={() => { if (props.mode === "use") look("page"); note(); }}
    // The quote tool taken up while a place is chosen comments on it.
    onTool={(tool) => { const took = props.mode === "use" || pointerTool() !== tool; if (props.mode === "use") look("page"); setCursor(null); setStroke(null); setQuoting(null); setPointerTool(tool); const place = took && tool === "quote" ? host.place?.() : null; if (place) addQuote(place); }}
    status={status()} compact={touchOnly} onRetake={() => { openNote(null); void take(true); }} ink={ink()} onInk={can.inks ? setInk : undefined} weight={weight()} onWeight={can.inks ? setWeight : undefined} size={textSize()} onSize={can.inks ? setTextSize : undefined} shape={shape()} onShape={setShape} onUndo={(reviewing() && undoable()) || surface?.canUndo() ? undoAny : undefined} onRedo={(reviewing() && redoable()) || surface?.canRedo() ? redoAny : undefined}
    undoSteps={surfaceSteps(true)} redoSteps={surfaceSteps(false)} onSteps={(back, count) => void (back ? surface?.undo(count) : surface?.redo(count))}
    replies={unread().reduce((sum, item) => sum + item.unread, 0)} sent={thread() ? 0 : earlier.latest?.length} onReplies={sentBefore}
    outstanding={unsent().filter((selection) => selection.comment.trim()).length} standing={thread() ? standing() : undefined}
    hand={hand()} onHand={can.listeners ? keepHand : undefined} agent={agent()?.name} heard={waiters.latest !== undefined} onNextAgent={(waiters.latest?.length ?? 0) > 1 ? nextAgent : undefined}
    canSend={canSend()} sending={sending()} onSend={() => void send()} onClose={props.onClose} />;

  return <Portal>
    <MarkupLayer ref={(element) => { layer = element; }} grounded={can.grounded} select={select()} text={pointerTool() === "quote" && showing() === "page"} frozen={showing() === "screenshot" ? picture()?.url : undefined} hidden={taking() || props.hidden}>
      <For each={selections}>{(selection) => <Show when={floats(selection) && selection.on === showing() && !(selection.sent && resolvedOf(selection.sent))}>
        <Show when={selection.drawings} fallback={<Show when={selection.place} fallback={<MarkupMark kind="chosen" box={box(selection.elements)} tag={tagOf(selection)} current={openId() === selection.id} onOpen={() => openCard(selection)} />}>{(place) => <Show when={drawsPlaces}>
          <Index each={linesNow(place())}>{(line, at) => <MarkupMark kind="quote" box={line()} tag={at ? undefined : tagOf(selection)} current={openId() === selection.id} onOpen={at ? undefined : () => openCard(selection)} />}</Index></Show>}</Show>}>{(drawings) => <>
          <For each={drawings()}>{(drawing, at) => drawing.kind === "text"
            ? <MarkupText ref={(element) => { textField = element; }} at={drawing.points[0]!} ink={drawing.ink} size={drawing.font} shift={shiftOf(selection)} value={drawing.text ?? ""} editable={openId() === selection.id}
                onInput={(value, element) => setSelections((candidate) => candidate.id === selection.id, "drawings", at(), produce((draft) => { draft.text = value; draft.size = { width: element.offsetWidth, height: element.offsetHeight }; }))} onDone={() => textDone(selection.id, at())} />
            : <MarkupDrawing kind={drawing.kind} points={drawing.points} ink={drawing.ink} weight={drawing.weight} shift={shiftOf(selection)} current={openId() === selection.id} />}</For>
          <MarkupMark kind="drawn" box={extent(selection)} tag={tagOf(selection)} onOpen={() => openCard(selection)} />
        </>}</Show>
        <Show when={ofPieces(selection) && selection.elements.length > 1}><For each={selection.elements}>{(element) => <MarkupMark kind="member" box={box([element])} />}</For></Show>
      </Show>}</For>
      <Show when={select() && cursor()} keyed>{(element) => <Show when={!sameBox(box([element]), open() && floats(open()) ? box(open()!.elements) : null)}><MarkupMark kind="cursor" box={box([element])} name={nameOf([element])} /></Show>}</Show>
      <Show when={stroke()}>{(drawn) => <MarkupDrawing kind={drawn().kind} points={drawn().points} ink={ink()} weight={weight()} current />}</Show>
      <Show when={drawsPlaces && quoting()}>{(place) => <Index each={(frame(), boxesOf(place()))}>{(line) => <MarkupMark kind="quote" box={line()} />}</Index>}</Show>
      {/* While the box is open, what it asks about is marked as asked of someone. */}
      <Show when={drawsPlaces && asking()?.place}>{(place) => <Index each={linesNow(place())}>{(line) => <MarkupMark kind="asked" box={line()} />}</Index>}</Show>
      <Show when={!props.hidden && (asking() || working())}><MarkupAsk name={asking()?.name ?? ""} names={(waiters.latest ?? []).map((waiter) => waiter.name)} at={askAt() ?? { opacity: 0 }} onName={(name) => setAsking({ ...asking()!, name })}
        value={draft()} onInput={setDraft} onThread={host.thread} working={asking() || !working() ? undefined : { label: working()!.label, onStop: stopWork }}
        onSend={(words) => { const { place, name } = asking()!; shutAsk(true); setDraft(""); void request(place, words, { to: name }).catch((error: Error) => { setDraft(words); host.notify("failed", `Not asked: ${error.message}`); }); }} onClose={shutAsk} /></Show>
      <Show when={marquee()}>{(drag) => <>
        <MarkupMark kind="marquee" box={drag()} />
        <Show when={aimed().length > 1}><For each={aimed()}>{(element) => <MarkupMark kind="member" box={box([element])} />}</For></Show>
        <Show when={aimed().length}><MarkupMark kind="cursor" box={box(aimed())} name={nameOf(aimed())} /></Show>
      </>}</Show>
      <Show when={listing()}>
        <MarkupNotes lift={barLift()}><For each={earlier.latest}>{(item) => <MarkupNote open={false} tag="" name={item.first || `${item.comments} comments`} onInput={() => {}} onOpen={() => follow(item.id, true)}
          value={`${item.unread ? `${item.unread} unread · ` : ""}${item.state === "handled" ? "Handled" : item.state === "taken" ? `${item.by ?? "A session"} is working on it` : item.by ? `Sent to ${item.by}` : "Saved"} · ${item.comments} ${item.comments === 1 ? "comment" : "comments"}`} />}</For></MarkupNotes>
        <MarkupBar out={props.moving} thin={can.thin} thread onBack={leave} view="use" onView={() => {}} tool="select" onTool={() => {}} onNote={() => {}} status="Sent before" canSend={false} onSend={() => {}} onClose={props.onClose} />
      </Show>
      <Show when={alone() && thread()}>{(item) => <>
        <MarkupNotes lift={barLift()}>
          <Show when={saidOf(null).length || replyTo() === null}><MarkupNote ref={(element) => { noteField = element; }} open={replyTo() === null} tag="" name={item().by ?? "The item"} said={saidOf(null)} by={item().by ?? undefined} state={item().working ? { label: "Working on it", busy: true } : undefined} placeholder="Write back" value={reply()} onOpen={() => { setReply(""); setReplyTo(null); queueMicrotask(() => noteField?.focus()); }} onInput={setReply} onSay={() => void answer()} /></Show>
          <For each={item().comments.filter((comment) => !comment.resolved)}>{(comment) => <MarkupNote ref={(element) => { noteField = element; }} open={replyTo() === comment.n} tag={String(comment.n)} name={comment.name} words={comment.comment} said={saidOf(comment.n)} by={item().by ?? undefined} state={stateOf(comment.n)} placeholder="Write back" resolved={comment.resolved}
            value={reply()} onOpen={() => { setReply(""); setReplyTo(comment.n); queueMicrotask(() => noteField?.focus()); }} onInput={setReply} onSay={() => void answer()} onResolve={(resolved) => settle(comment.n, resolved)} />}</For>
        </MarkupNotes>
        <MarkupBar out={props.moving} thin={can.thin} thread onBack={leave} view="use" onView={() => {}} tool="select" onTool={() => {}} onNote={() => {}} status={standing()} canSend={false} onSend={() => {}} onClose={props.onClose} />
      </>}</Show>
      <Show when={!capturing() && !alone() && !listing()}>
        <Show when={floats(open()) && open()} keyed>{(selection) =>
          <MarkupNote ref={(element) => { noteField = element; }} float={noteAt() ? { left: `${noteAt()!.left}px`, top: `${noteAt()!.top}px` } : { opacity: 0 }} open tag={headOf(selection) ? tagOf(selection) : ""} name={headOf(selection) ? titleOf(selection) : ""} quote={selection.quote} source={sourceLine(selection)} state={forWhom(selection)}
            value={selection.comment} onOpen={() => {}} onInput={write(selection)} onDone={() => openNote(null)} onRemove={() => remove(selection.id)} sendNow={offersLive ? live() : undefined} onSendNow={agent() ? (on) => { keepLive(on); noteField?.focus({ preventScroll: true }); } : undefined} />}
        </Show>
        <For each={selections}>{(selection) => <Show when={stands(selection)}>
          <MarkupNote key={`${UNSENT}${selection.id}`} float={standsAt()[selection.id] ? { left: `${standsAt()[selection.id]!.left}px`, top: `${standsAt()[selection.id]!.top}px`, width: standsAt()[selection.id]!.width === undefined ? undefined : `${standsAt()[selection.id]!.width}px` } : { opacity: 0 }} open={false} tag={headOf(selection) ? tagOf(selection) : ""} name={headOf(selection) ? titleOf(selection) : ""} quote={selection.quote} source={sourceLine(selection)}
            value={selection.comment} onOpen={() => openNote(selection.id)} onInput={write(selection)} onRemove={() => remove(selection.id)} state={forWhom(selection) ?? { label: "Not sent" }} />
        </Show>}</For>
        <Show when={selections.some((selection) => !(selection.sent && resolvedOf(selection.sent)) && !stands(selection) && (!floats(selection) || selection.id !== openId()))}>
          <MarkupNotes lift={barLift()}><For each={selections}>{(selection) => <Show when={!(selection.sent && resolvedOf(selection.sent)) && !stands(selection) && (!floats(selection) || selection.id !== openId())}>
            <Show when={selection.sent} fallback={<>
            <MarkupNote ref={(element) => { noteField = element; }} open={openId() === selection.id} tag={tagOf(selection)} name={titleOf(selection)} quote={selection.quote} source={sourceLine(selection)} picture={selection.whole ? picture()?.url : selection.preview}
              value={selection.comment} onOpen={() => { if (floats(selection) && props.mode === "select") show(selection.on); openNote(selection.id); }} onInput={write(selection)} onRemove={() => remove(selection.id)} state={forWhom(selection) ?? (lastSent() || offersLive ? { label: "Not sent" } : undefined)} />
            </>}>{(n) => <MarkupNote ref={(element) => { noteField = element; }} open={replyTo() === n()} tag={tagOf(selection)} name={titleOf(selection)} picture={selection.preview} words={selection.comment} said={saidOf(n())} by={thread()?.by ?? undefined} state={stateOf(n())} placeholder="Write back"
              value={reply()} onOpen={() => startReply(n())} onInput={setReply} resolved={resolvedOf(n())} onSay={() => void answer()} onResolve={(resolved) => settle(n(), resolved)} />}</Show>
          </Show>}</For></MarkupNotes>
        </Show>
        <Show when={can.bar === "slot" || home()} fallback={bar()}><Show when={!props.hidden && home()} keyed>{(slot) => <Portal mount={slot} ref={(element: HTMLDivElement) => { element.style.display = "contents"; element.toggleAttribute("data-frost-grounded", Boolean(can.grounded)); }}>{bar()}</Portal>}</Show></Show>
      </Show>
    </MarkupLayer>
  </Portal>;
}
