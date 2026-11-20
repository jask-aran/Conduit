import { DropdownMenu as KMenu } from "@kobalte/core/dropdown-menu";
import { Popover as KPopover } from "@kobalte/core/popover";
import { ContextMenu as KContextMenu } from "@kobalte/core/context-menu";
import type { FocusOutsideEvent } from "@kobalte/core";
import { createContext, createEffect, Index, Show, type ValidComponent, createMemo, createSignal, createUniqueId, For, on, onCleanup, onMount, splitProps, useContext, type ComponentProps, type JSX, type ParentProps } from "solid-js";
import { haptic, overlayHaptics } from "./haptics";
import { createFullscreenPortalMount } from "./portal";
import { Note } from "./state";

/* Row menus wait for the first open: building every row's menu machinery takes a tenth of a second of a phone's first
 * open. Until `attachRowMenus()` rows draw as the elements they wrap. */
const [rowMenusAttached, setRowMenusAttached] = createSignal(false);
export const attachRowMenus = () => setRowMenusAttached(true);
import { Dynamic } from "solid-js/web";
import { Menu as Surface, type Measure, MenuAction, Item, RowAction, RowGroup, Section, MenuPanel, MenuParent, SearchSection } from "./popover";
import { Button, SelectTrigger, SliderValue } from "./controls";
import { PillButton } from "./pill";
// Both are measured once, until the window or Interface size changes: Kobalte reads them on every position update,
// and a probe each time would lay the page out again.
let edges: unknown, gapPx: number | undefined;
if (typeof window !== "undefined") for (const change of ["resize", "conduit:ui-scale"]) addEventListener(change, () => { edges = gapPx = undefined; });
/* A touch that picks a row closes the menu on pointerup, and its click would then land on whatever was under the menu,
 * so the next click within the tap's time does nothing. Mice are untouched. */
const SURFACES = "[data-slot='ui-menu-content'], [data-slot='ui-menu-sub-content'], [data-slot='ui-context-menu-content'], [data-slot='ui-popover-content']";
let spent: { surface: Element; until: number } | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("pointerup", (event) => {
    const surface = event.pointerType === "mouse" ? null : (event.target as Element | null)?.closest?.(SURFACES);
    if (surface) spent = { surface, until: performance.now() + 700 };
  }, true);
  document.addEventListener("click", (event) => {
    const tap = spent;
    if (!tap || performance.now() > tap.until) { spent = null; return; }
    spent = null;
    if (tap.surface.isConnected && tap.surface.contains(event.target as Node)) return;
    event.preventDefault();
    event.stopPropagation();
  }, true);
}

function edgePadding() { return (edges ??= measureEdges()) as number; }
function measureEdges() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;padding:var(--safe-area-inset-top, env(safe-area-inset-top, 0px)) var(--safe-area-inset-right, env(safe-area-inset-right, 0px)) var(--safe-area-inset-bottom, env(safe-area-inset-bottom, 0px)) var(--safe-area-inset-left, env(safe-area-inset-left, 0px))";
  document.body.append(probe);
  const style = getComputedStyle(probe);
  const side = (inset: string) => 8 + (parseFloat(inset) || 0);
  const padding = { top: side(style.paddingTop), right: side(style.paddingRight), bottom: side(style.paddingBottom), left: side(style.paddingLeft) };
  probe.remove();
  // Each edge its own: floating-ui takes a side each, though Kobalte's type says a number.
  return padding as unknown as number;
}
function popoverGap() { return gapPx ??= measureGap(); }
function measureGap() {
  const probe = document.createElement("div");
  probe.style.cssText = "position:fixed;visibility:hidden;pointer-events:none;width:var(--popover-gap)";
  document.body.append(probe);
  const gap = probe.getBoundingClientRect().width;
  probe.remove();
  return gap;
}
export const DropdownMenu = Object.assign((props: ComponentProps<typeof KMenu>) => {
  // Measured once, as the menu is made: inside the JSX each is a getter Kobalte reads on every position update.
  const padding = edgePadding(), gap = popoverGap();
  overlayHaptics(() => props.open);
  return <KMenu overflowPadding={padding} gutter={gap} {...props} onOpenChange={(open) => { haptic(open ? "open" : "dismiss"); props.onOpenChange?.(open); }} />;
}, KMenu);
/** `now`: the menu of one surface, made with it, so its trigger is never made again when row menus attach (a sheet's grid). */
export const ContextMenu = (props: ParentProps<{ placement?: "right-start" | "bottom-start"; now?: boolean; onOpenChange?: (open: boolean) => void }>) =>
  <Show when={props.now || rowMenusAttached()} fallback={<RowMenuDeferred.Provider value={true}>{props.children}</RowMenuDeferred.Provider>}>
    <KContextMenu modal={false} fitViewport overflowPadding={edgePadding()} placement={props.placement ?? "right-start"} onOpenChange={(open) => { haptic(open ? "hold" : "dismiss"); props.onOpenChange?.(open); }}>{props.children}</KContextMenu>
  </Show>;
const RowMenuDeferred = createContext(false);
// Typed as Kobalte's own trigger, so each row's props are checked.
export const ContextMenuTrigger = ((props: Record<string, unknown>) => {
  if (!useContext(RowMenuDeferred)) return <KContextMenu.Trigger {...props} />;
  const [local, rest] = splitProps(props, ["as"]);
  return <Dynamic component={(local.as as ValidComponent | undefined) || "div"} {...rest} />;
}) as typeof KContextMenu.Trigger;
export const MenuGroup = KMenu.Group;
export const ContextMenuGroup = KContextMenu.Group;
export const MenuControl = KMenu.Trigger;
export function MenuTrigger(props: ParentProps<{ disabled?: boolean; "aria-label"?: string }>) { return <KMenu.Trigger as={Button} variant="ghost" {...props} />; }
/** Keeps focus in what is being typed: on a phone, a moment away from the text makes Android drop and re-raise the
 *  keyboard. */
export function MenuPillTrigger(props: { label: string; icon: JSX.Element; open?: boolean; disabled?: boolean; keep: () => boolean; ref?: (element: HTMLButtonElement) => void }) {
  return <KMenu.Trigger as={(attrs: ComponentProps<typeof PillButton>["button"]) => <PillButton label={props.label} icon={props.icon} open={props.open} button={attrs} />}
    disabled={props.disabled} onPointerDown={(event: PointerEvent) => event.preventDefault()}
    ref={(element: HTMLButtonElement) => { holdFocus(element, props.keep); props.ref?.(element); }} />;
}
/** Kobalte's own focus calls (the trigger on close, the menu on open) are declined while `keep()`. */
function holdFocus(element: HTMLElement, keep: () => boolean) {
  const focus = element.focus.bind(element);
  element.focus = (options?: FocusOptions) => { if (!keep()) focus(options); };
}
type Caps = { width?: Measure; height?: Measure; unfolds?: boolean };
type ContentProps = ParentProps<Caps & { keep?: () => boolean; onOpenAutoFocus?: (event: Event) => void; onPointerDownOutside?: (event: Event) => void; onFocusOutside?: (event: FocusOutsideEvent) => void; onCloseAutoFocus?: (event: Event) => void }>;
type RowProps = Omit<ComponentProps<typeof Item>, "onSelect"> & { onSelect?: () => void; closeOnSelect?: boolean };
type ChoiceProps = RowProps & { value: string };
export function MenuContent(props: ContentProps) {
  const mount = createFullscreenPortalMount();
  const [local, rest] = splitProps(props, ["keep"]);
  return <KMenu.Portal mount={mount()}><KMenu.Content as={Surface} data-piece="MenuContent" data-slot="ui-menu-content" style={{ "--menu-room": "var(--kb-popper-content-available-height)" }}
    ref={(element: HTMLElement) => { if (local.keep) holdFocus(element, local.keep); }} {...rest}><MenuBody>{props.children}</MenuBody></KMenu.Content></KMenu.Portal>;
}
export function ContextMenuContent(props: ParentProps<Caps & { onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }>) {
  if (useContext(RowMenuDeferred)) return null;
  const mount = createFullscreenPortalMount();
  return <KContextMenu.Portal mount={mount()}><KContextMenu.Content as={Surface} data-piece="ContextMenuContent" data-slot="ui-context-menu-content" width={props.width} height={props.height} onOpenAutoFocus={props.onOpenAutoFocus} onCloseAutoFocus={props.onCloseAutoFocus} style={{ "--menu-room": "var(--kb-popper-content-available-height)" }}><MenuBody>{props.children}</MenuBody></KContextMenu.Content></KContextMenu.Portal>;
}
type ItemProps = ParentProps<{ disabled?: boolean; variant?: "destructive"; onSelect?: () => void }>;
export const MenuItem = (props: ItemProps) => <KMenu.Item as={MenuAction} disabled={props.disabled} onSelect={props.onSelect} data-destructive={props.variant === "destructive" ? "" : undefined}>{props.children}</KMenu.Item>;
export const ContextMenuItem = (props: ItemProps) => <KContextMenu.Item as={MenuAction} disabled={props.disabled} onSelect={props.onSelect} data-destructive={props.variant === "destructive" ? "" : undefined}>{props.children}</KContextMenu.Item>;

export const MenuRadioGroup = KMenu.RadioGroup;
export const MenuRadioItem = (props: ChoiceProps) => <KMenu.RadioItem as={Item} {...props} closeOnSelect={props.closeOnSelect ?? true} />;
export const MenuSubTrigger = (props: RowProps) => {
  const submenu = useContext(SubmenuContext);
  return <KMenu.SubTrigger as={Item} {...props} ref={submenu?.setTrigger} onPointerMove={(event: PointerEvent) => { if (submenu?.phone()) event.preventDefault(); }} opens />;
};
export const MenuSubValue = (props: ParentProps<{ disabled?: boolean }>) => {
  const submenu = useContext(SubmenuContext);
  return <KMenu.SubTrigger as={SliderValue} disabled={props.disabled} ref={submenu?.setTrigger} onPointerMove={(event: PointerEvent) => { if (submenu?.phone()) event.preventDefault(); }}>{props.children}</KMenu.SubTrigger>;
};
export const useMenuBack = () => useContext(SubmenuContext)?.close ?? (() => {});
export function MenuSubContent(props: ParentProps<Caps>) {
  const mount = createFullscreenPortalMount();
  const submenu = useContext(SubmenuContext);
  return <KMenu.Portal mount={mount()}><KMenu.SubContent as={submenu?.phone() ? MenuPanel : Surface} ref={submenu?.setContent} data-piece="MenuSubContent" data-slot="ui-menu-sub-content" width={props.width} height={props.height}
    style={{ "--menu-room": "var(--kb-popper-content-available-height)" }}><MenuBody>{props.children}</MenuBody></KMenu.SubContent></KMenu.Portal>;
}
export const MenuSection = (props: ParentProps<{ title?: string; note?: JSX.Element; hidden?: boolean }>) => <KMenu.Group as={Section} title={props.title} note={props.note} hidden={props.hidden}>{props.children}</KMenu.Group>;
export type MenuRowAction = { label: string; icon: JSX.Element; onSelect: () => void; disabled?: boolean; destructive?: boolean };
export const MenuRow = (props: RowProps & { actions?: MenuRowAction[] }) => {
  const [local, rest] = splitProps(props, ["actions"]);
  return <Show when={local.actions?.length} fallback={<KMenu.Item as={Item} {...rest} />}>
    <RowGroup actions={<Index each={local.actions}>{(action) =>
      <KMenu.Item as={RowAction} label={action().label} icon={action().icon} textValue={action().label} disabled={action().disabled} destructive={action().destructive} onSelect={() => action().onSelect()} />}</Index>}>
      <KMenu.Item as={Item} {...rest} />
    </RowGroup>
  </Show>;
};

const MenuLayerContext = createContext<(child: (() => void) | undefined) => void>();
const SubmenuContext = createContext<{
  phone: () => boolean;
  close: () => void;
  setTrigger: (element: HTMLElement) => void;
  setContent: (element: HTMLElement) => void;
}>();
function MenuBody(props: ParentProps) {
  const [child, setChild] = createSignal<(() => void) | undefined>();
  let consumeTap = false;
  const consume = (event: Event) => {
    if (!consumeTap) return;
    event.preventDefault();
    event.stopPropagation();
  };
  return <MenuLayerContext.Provider value={(next) => setChild(() => next)}><MenuParent under={!!child()}
    on:pointerdown={{ capture: true, handleEvent: (event) => {
      consumeTap = !!child();
      if (!consumeTap) return;
      consume(event);
      child()?.();
    }}} on:pointerup={{ capture: true, handleEvent: consume }} on:click={{ capture: true, handleEvent: consume }}>{props.children}</MenuParent></MenuLayerContext.Provider>;
}
export function MenuSub(props: ParentProps<{ phone?: boolean }>) {
  const [open, setOpen] = createSignal(false);
  const [trigger, setTrigger] = createSignal<HTMLElement>();
  const [content, setContent] = createSignal<HTMLElement>();
  const setParentChild = useContext(MenuLayerContext);
  const close = () => { setOpen(false); trigger()?.focus({ preventScroll: true }); };
  // Escape in an open submenu goes back one level, as a desktop's menus do (Kobalte's shuts the whole menu); on a phone a tap outside it does too.
  createEffect(() => {
    if (!open()) return;
    if (props.phone) setParentChild?.(close);
    const back = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      // A deeper submenu handles its own Back before this level.
      if (event.target instanceof Element && event.target.closest('[role="menu"]') !== content()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    };
    document.addEventListener("keydown", back, true);
    onCleanup(() => { if (props.phone) setParentChild?.(undefined); document.removeEventListener("keydown", back, true); });
  });
  const anchorRect = (anchor?: HTMLElement) => {
    if (!props.phone) return anchor?.getBoundingClientRect();
    const parent = anchor?.closest<HTMLElement>('[role="menu"]');
    const panel = content();
    if (!parent || !panel) return anchor?.getBoundingClientRect();
    const box = parent.getBoundingClientRect();
    const inset = parseFloat(getComputedStyle(panel).paddingLeft);
    const offset = parent.querySelector<HTMLElement>(".ui-row")?.getBoundingClientRect().height ?? 0;
    const size = panel.getBoundingClientRect();
    const row = anchor!.getBoundingClientRect();
    const edge = edgePadding() as unknown as { top: number; bottom: number };
    const hangs = box.top + box.height / 2 < innerHeight / 2;
    const y = hangs ? row.top : row.bottom - size.height;
    return { x: Math.max(inset, Math.min(box.left + offset, innerWidth - size.width - inset)), y: Math.max(edge.top, Math.min(y, innerHeight - size.height - edge.bottom)), width: 0, height: 0 };
  };
  return <SubmenuContext.Provider value={{ phone: () => !!props.phone, close, setTrigger, setContent }}><KMenu.Sub open={open()} onOpenChange={(next) => { haptic(next ? "open" : "dismiss"); setOpen(next); }} getAnchorRect={anchorRect} fitViewport overflowPadding={edgePadding()}>{props.children}</KMenu.Sub></SubmenuContext.Provider>;
}

/**
 * A menu's keys would take the typing, so this is the menu's surface without them. `anchorRect`: where it is placed when that is not `anchorRef`'s box (a run
 * of selected text), read again as `anchorRef`'s scroller moves; a new one places it again. `kept`: its content stays built while shut, out of sight in its
 * leave move, for one that opens and shuts as fast as typing (building it again each time is a long task).
 */
export function Popover(props: ParentProps<{ open?: boolean; onOpenChange?: (open: boolean) => void; anchorRef?: () => HTMLElement | undefined; anchorRect?: () => DOMRect | undefined; placement?: "bottom-start" | "bottom-end" | "top-start" | "top-end"; kept?: boolean }>) {
  const padding = edgePadding(), gap = popoverGap();
  overlayHaptics(() => props.open);
  return <KPopover open={props.open} onOpenChange={(open) => { haptic(open ? "open" : "dismiss"); props.onOpenChange?.(open); }} anchorRef={props.anchorRef} getAnchorRect={props.anchorRect} placement={props.placement || "bottom-end"} gutter={gap} fitViewport overflowPadding={padding} forceMount={props.kept}>{props.children}</KPopover>;
}
export const PopoverTrigger = KPopover.Trigger;
export function PopoverContent(props: ParentProps<Caps & { "aria-label"?: string; wide?: boolean; snug?: boolean; onPointerDownOutside?: (event: Event & { target: EventTarget | null }) => void; onOpenAutoFocus?: (event: Event) => void; onCloseAutoFocus?: (event: Event) => void }>) {
  const mount = createFullscreenPortalMount();
  return <KPopover.Portal mount={mount()}><KPopover.Content as={Surface} data-piece="PopoverContent" data-slot="ui-popover-content" style={{ "--menu-room": "var(--kb-popper-content-available-height)" }} {...props} /></KPopover.Portal>;
}

export function SearchList<T>(props: {
  items: T[];
  /** Whether a row stays for the typed text (already trimmed and lower-cased). */
  matches: (item: T, needle: string) => boolean;
  onChoose: (item: T) => void;
  isCurrent?: (item: T) => boolean;
  /** Opened with the current item active (else the first), so Enter takes it and the arrows go on from it, as a dropdown cell's list (a list of values to pick one of). */
  onCurrent?: boolean;
  placeholder: string;
  empty?: string;
  row: (item: T) => { icon?: JSX.Element; label: JSX.Element; meta?: JSX.Element; title?: string };
}) {
  const id = createUniqueId();
  const [query, setQuery] = createSignal("");
  const [active, setActive] = createSignal(props.onCurrent ? Math.max(0, props.isCurrent ? props.items.findIndex(props.isCurrent) : 0) : -1);
  const rows = createMemo(() => {
    const needle = query().trim().toLowerCase();
    return needle ? props.items.filter((item) => props.matches(item, needle)) : props.items;
  });
  let list: HTMLDivElement | undefined;
  createEffect(on(query, () => setActive(query().trim() ? 0 : -1), { defer: true }));
  createEffect(on(active, (index) => list?.querySelectorAll(".ui-row")[index]?.scrollIntoView({ block: "nearest" })));
  const move = (step: number) => {
    const count = rows().length;
    if (count) setActive((index) => index < 0 ? (step > 0 ? 0 : count - 1) : (index + step + count) % count);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown" || event.key === "ArrowUp") { event.preventDefault(); move(event.key === "ArrowDown" ? 1 : -1); }
    else if (event.key === "Enter") {
      const row = rows()[active()] ?? (query().trim() ? rows()[0] : undefined);
      if (row !== undefined) { event.preventDefault(); props.onChoose(row); }
    }
  };
  return <>
    <SearchSection placeholder={props.placeholder} value={query()} onInput={setQuery}
      field={{ role: "combobox", "aria-expanded": true, "aria-controls": `${id}-list`, "aria-activedescendant": active() >= 0 ? `${id}-${active()}` : undefined, onKeyDown, autofocus: true }} />
    <Section id={`${id}-list`} role="listbox" ref={list} scroll>
      <For each={rows()} fallback={<Note kind="menu">{props.empty ?? "No matches."}</Note>}>{(item, index) => {
        const row = props.row(item);
        return <Item role="option" id={`${id}-${index()}`} tabIndex={-1} aria-selected={active() === index()} active={active() === index()} checked={props.isCurrent?.(item) || undefined}
          icon={row.icon} meta={row.meta} title={row.title} onCursor={() => setActive(index())} onClick={() => props.onChoose(item)}>{row.label}</Item>;
      }}</For>
    </Section>
  </>;
}

/** The hidden native select stays the value's owner, and its id, name and title go to the trigger so a label's `for`
 *  reaches it. */
export function Select(props: JSX.SelectHTMLAttributes<HTMLSelectElement> & { bare?: boolean; search?: string; look?: "field" | "title" | "icon"; icon?: JSX.Element }) {
  const [local, rest] = splitProps(props, ["ref", "id", "title", "disabled", "children", "aria-label", "bare", "search", "look", "icon"]);
  const [searching, setSearching] = createSignal(false);
  let select!: HTMLSelectElement;
  const [value, setValue] = createSignal("");
  const [label, setLabel] = createSignal("");
  const [options, setOptions] = createSignal<Array<{ value: string; label: string; disabled: boolean }>>([]);
  const read = () => {
    // A value given before its options existed (drawn by a <For>) fell back to the first option: put it back.
    const wanted = rest.value == null ? null : String(rest.value);
    if (wanted !== null && select.value !== wanted && Array.from(select.options).some((option) => option.value === wanted)) select.value = wanted;
    setValue(select.value);
    setLabel(select.selectedOptions[0]?.textContent || "");
    setOptions(Array.from(select.options, (option) => ({ value: option.value, label: option.textContent || "", disabled: option.disabled })));
  };
  onMount(() => {
    read();
    const observer = new MutationObserver(read);
    observer.observe(select, { childList: true, subtree: true, characterData: true, attributes: true });
    onCleanup(() => observer.disconnect());
  });
  // A value set from code (a reactive value prop) lands after the options; read it once it has.
  createEffect(on(() => rest.value, () => queueMicrotask(read), { defer: true }));
  const choose = (next: string) => {
    if (next === select.value) return;
    select.value = next;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    read();
  };
  return <>
    <Show when={local.search} fallback={<DropdownMenu modal={false} placement="bottom-end" onOpenChange={(open) => open && read()}>
      <KMenu.Trigger as={SelectTrigger} id={local.id} title={local.title} disabled={local.disabled} aria-label={local["aria-label"]} value={label()} bare={local.bare ?? true} look={local.look} icon={local.icon} />
      <MenuContent>
        <KMenu.RadioGroup value={value()} onChange={choose}>
          <For each={options()}>{(option) => <MenuRadioItem value={option.value} disabled={option.disabled}>{option.label}</MenuRadioItem>}</For>
        </KMenu.RadioGroup>
      </MenuContent>
    </DropdownMenu>}>
      <Popover open={searching()} onOpenChange={(open) => { if (open) read(); setSearching(open); }}>
        <PopoverTrigger as={SelectTrigger} id={local.id} title={local.title} disabled={local.disabled} aria-label={local["aria-label"]} value={label()} bare={local.bare ?? true} look={local.look} icon={local.icon} />
        <PopoverContent aria-label={local["aria-label"]}>
          <SearchList items={options().filter((option) => option.value && !option.disabled)} placeholder={local.search!}
            matches={(option, needle) => option.label.toLowerCase().includes(needle)} isCurrent={(option) => option.value === value()}
            onChoose={(option) => { setSearching(false); choose(option.value); }} row={(option) => ({ label: option.label })} />
        </PopoverContent>
      </Popover>
    </Show>
    <select {...rest} hidden disabled={local.disabled} ref={(element) => { select = element; (local.ref as ((element: HTMLSelectElement) => void) | undefined)?.(element); }}>{local.children}</select>
  </>;
}
