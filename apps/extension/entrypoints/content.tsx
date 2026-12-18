import { defineContentScript } from "wxt/utils/define-content-script";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  Tracker,
  selector,
  listSelector,
  notation,
  readBoard,
} from "../src/board";
import {
  matches,
  allowedPage,
  send,
  position,
  type Position,
} from "../src/protocol";
import { Overlay, type Box, type View } from "../src/Overlay";
import css from "../src/overlay.css?inline";

const control = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("toggle") }),
  z.strictObject({ type: z.literal("refresh") }),
  z.strictObject({ type: z.literal("sync"), fen: position.shape.start }),
  z.strictObject({ type: z.literal("inspect") }),
  z.strictObject({ type: z.literal("hide") }),
]);

export default defineContentScript({
  matches,
  runAt: "document_idle",
  allFrames: false,
  main(ctx) {
    if (window.top !== window || !allowedPage(location.href)) return;
    const tracker = new Tracker();
    const host = document.createElement("neurochess-practice");
    const shadow = host.attachShadow({ mode: "open" });
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    shadow.adoptedStyleSheets = [sheet];
    const mount = document.createElement("div");
    shadow.append(mount);
    const root = createRoot(mount);
    let board: HTMLElement | null = null,
      list: Element | null = null;
    let active = false,
      peek = false,
      candidate = false,
      disposed = false;
    let debounce = 0,
      hold = 0,
      raf = 0,
      epoch = 0;
    let view: View | null = null,
      lastBox = "",
      pending = false,
      signature = "",
      placement = "";
    let route = location.pathname;
    const enabled = () =>
      !disposed &&
      (active || peek) &&
      allowedPage(location.href) &&
      !document.hidden;
    function layout(force = false) {
      if (!enabled() || !board || !view || !board.isConnected) {
        if (host.isConnected) host.remove();
        return;
      }
      const r = board.getBoundingClientRect(),
        v = window.visualViewport;
      const box: Box = {
        x: r.left,
        y: r.top,
        size: r.width,
        left: v?.offsetLeft ?? 0,
        top: v?.offsetTop ?? 0,
        width: v?.width ?? innerWidth,
        height: v?.height ?? innerHeight,
      };
      if (
        r.width < 60 ||
        r.bottom < box.top ||
        r.top > box.top + box.height ||
        r.right < box.left ||
        r.left > box.left + box.width
      ) {
        host.remove();
        lastBox = "";
        return;
      }
      const parent = document.fullscreenElement ?? document.documentElement;
      if (host.parentNode !== parent) parent.append(host);
      const key = Object.values(box).join(",");
      if (force || key !== lastBox) {
        lastBox = key;
        root.render(<Overlay box={box} view={view} />);
      }
    }
    function watch() {
      if (raf || !enabled()) return;
      const tick = () => {
        raf = 0;
        if (!enabled()) {
          stop();
          return;
        }
        layout();
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }
    function invalidate() {
      epoch++;
      signature = "";
      placement = "";
      view = null;
      lastBox = "";
      host.remove();
      if (pending) {
        pending = false;
        void send({ type: "cancel" });
      }
    }
    function stop() {
      invalidate();
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
    }
    function show(next: View) {
      view = next;
      layout(true);
      watch();
    }
    function display(snapshot: Position) {
      const fingerprint = JSON.stringify(snapshot);
      if (fingerprint === signature) return;
      invalidate();
      signature = fingerprint;
      placement = snapshot.placement;
      const generation = epoch;
      pending = true;
      const bottom = snapshot.bottom;
      show({ bottom, loading: true });
      void send({ type: "analyze", position: snapshot }).then((reply) => {
        if (generation !== epoch || !enabled() || !board) return;
        pending = false;
        const now = readBoard(board);
        if (
          !now ||
          now.placement !== snapshot.placement ||
          now.bottom !== bottom
        ) {
          schedule();
          return;
        }
        if (reply.kind === "analysis") show({ bottom, advice: reply.value });
        else
          show({
            bottom,
            error: reply.kind === "error" ? reply.error : "unexpected",
          });
      });
    }
    function scan() {
      clearTimeout(debounce);
      if (!allowedPage(location.href) || !board || document.hidden) {
        stop();
        return;
      }
      const snap = readBoard(board);
      if (!snap) {
        stop();
        return;
      }
      const state = tracker.update(snap, notation(list));
      if (!enabled()) return;
      if (!state) {
        invalidate();
        show({ bottom: snap.bottom, error: "sync" });
        return;
      }
      display(state);
    }
    function schedule() {
      clearTimeout(debounce);
      if (!allowedPage(location.href)) {
        stop();
        return;
      }
      if (enabled() && board) {
        const now = readBoard(board);
        if (
          !now ||
          !view ||
          now.bottom !== view.bottom ||
          now.placement !== placement
        )
          invalidate();
      }
      debounce = window.setTimeout(scan, 110);
    }
    const mutations = new MutationObserver((records) => {
      if (
        records.some(
          ({ target }) =>
            !(target instanceof Element) || !target.closest("svg.arrows"),
        )
      )
        schedule();
    });
    const resize = new ResizeObserver(() => {
      layout(true);
      schedule();
    });
    function find() {
      if (disposed) return;
      if (route !== location.pathname) {
        route = location.pathname;
        active = peek = false;
        tracker.reset();
        stop();
      }
      const dialog = document.querySelector(
        "#game-over-modal > :not(style):not(script), #pause-modal > :not(style):not(script)",
      );
      const allowed =
        allowedPage(location.href) && !dialog?.getClientRects().length;
      const boards = allowed
        ? [...document.querySelectorAll<HTMLElement>(selector)]
        : [];
      const next = boards.length === 1 ? (boards[0] ?? null) : null;
      const moves = next ? document.querySelector(listSelector) : null;
      if (next === board && moves === list) return;
      mutations.disconnect();
      resize.disconnect();
      if (next !== board) {
        cancelKey();
        stop();
        tracker.reset();
      }
      board = next;
      list = moves;
      if (!board) return;
      mutations.observe(board, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
        attributeFilter: ["class", "orientation", "data-fen", "fen", "style"],
      });
      if (list)
        mutations.observe(list, {
          subtree: true,
          childList: true,
          characterData: true,
          attributes: true,
          attributeFilter: ["data-uci", "data-ply", "data-san", "class"],
        });
      resize.observe(board);
      schedule();
    }
    const tree = new MutationObserver(find);
    tree.observe(document.documentElement, { childList: true, subtree: true });
    function cancelKey() {
      clearTimeout(hold);
      candidate = false;
      if (peek) {
        peek = false;
        if (!active) stop();
      }
    }
    function toggle() {
      cancelKey();
      active = !active;
      if (active) {
        find();
        scan();
      } else stop();
    }
    function interactive(e: KeyboardEvent) {
      return e
        .composedPath()
        .some(
          (el) =>
            el instanceof HTMLElement &&
            (el.isContentEditable ||
              el.matches("input,textarea,select,[role=textbox]")),
        );
    }
    function down(e: KeyboardEvent) {
      if (!e.isTrusted || e.isComposing || !allowedPage(location.href)) return;
      if (e.key !== "Control") {
        cancelKey();
        if (e.key === "Escape" && !interactive(e)) {
          active = false;
          stop();
        }
        return;
      }
      if (
        e.repeat ||
        candidate ||
        e.altKey ||
        e.shiftKey ||
        e.metaKey ||
        interactive(e) ||
        !board
      )
        return;
      candidate = true;
      hold = window.setTimeout(() => {
        if (!candidate) return;
        candidate = false;
        if (!active) {
          peek = true;
          scan();
        }
      }, 260);
    }
    function up(e: KeyboardEvent) {
      if (e.key !== "Control" || !e.isTrusted) return;
      const tap =
        candidate && !interactive(e) && !e.altKey && !e.metaKey && !e.shiftKey;
      cancelKey();
      if (tap && allowedPage(location.href)) toggle();
    }
    const abort = new AbortController();
    const options = { capture: true, passive: true, signal: abort.signal };
    window.addEventListener("keydown", down, options);
    window.addEventListener("keyup", up, options);
    window.addEventListener("blur", cancelKey, options);
    window.addEventListener("pointerdown", cancelKey, options);
    window.addEventListener("wheel", cancelKey, options);
    window.addEventListener("popstate", find, options);
    window.addEventListener(
      "pageshow",
      () => {
        find();
        scan();
      },
      options,
    );
    window.addEventListener(
      "pagehide",
      () => {
        cancelKey();
        stop();
      },
      options,
    );
    document.addEventListener(
      "visibilitychange",
      () => {
        cancelKey();
        if (document.hidden) stop();
        else {
          find();
          scan();
        }
      },
      options,
    );
    const receive = (
      raw: unknown,
      sender: chrome.runtime.MessageSender,
      respond: (arg: unknown) => void,
    ) => {
      if (
        sender.id !== chrome.runtime.id ||
        sender.url !== chrome.runtime.getURL("popup.html") ||
        !allowedPage(location.href)
      )
        return;
      const parsed = control.safeParse(raw);
      if (!parsed.success) return;
      find();
      const cmd = parsed.data;
      if (cmd.type === "sync") {
        const snap = board && readBoard(board);
        if (!snap || !tracker.sync(cmd.fen, snap)) {
          respond({ ok: false });
          return;
        }
        active = true;
        invalidate();
        scan();
      }
      if (cmd.type === "toggle" && board) toggle();
      if (cmd.type === "refresh") {
        invalidate();
        scan();
      }
      if (cmd.type === "hide") {
        active = false;
        cancelKey();
        stop();
      }
      respond({
        ok: true,
        present: !!board,
        active,
        sync: view?.error === "sync",
      });
    };
    chrome.runtime.onMessage.addListener(receive);
    ctx.onInvalidated(() => {
      disposed = true;
      cancelKey();
      stop();
      clearTimeout(debounce);
      abort.abort();
      tree.disconnect();
      mutations.disconnect();
      resize.disconnect();
      root.unmount();
      chrome.runtime.onMessage.removeListener(receive);
    });
    find();
  },
});
