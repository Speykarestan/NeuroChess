import { defineContentScript } from "wxt/utils/define-content-script";
import { createRoot } from "react-dom/client";
import { z } from "zod";
import {
  Tracker,
  selector,
  listSelector,
  notation,
  notationOffset,
  explorerMoves,
  readBoard,
} from "../src/board";
import {
  matches,
  allowedPage,
  lobby,
  pageContext,
  send,
  position,
  type Position,
} from "../src/protocol";
import { reviewBoard, visible } from "../src/review";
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
    if (
      window.top !== window ||
      (!allowedPage(location.href) && !lobby(location.href))
    )
      return;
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
    let reviewId: string | undefined;
    let explorer: string | null = null;
    let historyVersion = 0;
    let historyState: "idle" | "loading" | "ready" = "idle";
    let lastSaved = "";
    let ply: number | null = null;
    let saveFailed = false;
    let writeVersion = 0;
    function loadHistory() {
      if (historyState !== "idle") return;
      const version = historyVersion;
      historyState = "loading";
      void send({ type: "loadHistory", reviewId }).then((reply) => {
        if (disposed || version !== historyVersion) return;
        if (
          reply.kind === "history" &&
          reply.line &&
          tracker.restore(reply.line)
        ) {
          lastSaved = JSON.stringify(reply.line);
        }
        historyState = "ready";
        scan();
      });
    }
    function saveHistory({ start, moves }: Position) {
      ply = moves.length;
      const line = { start, moves };
      const key = JSON.stringify(line);
      if (key === lastSaved) return;
      lastSaved = key;
      const version = ++writeVersion;
      void send({ type: "saveHistory", reviewId, line }).then((reply) => {
        if (disposed || version !== writeVersion) return;
        saveFailed = reply.kind !== "saved";
        if (saveFailed) lastSaved = "";
      });
    }
    let waitReason: "loading" | "dialog" | null = null;
    let queued = false;
    function queueReview(waiting: boolean) {
      if (queued === waiting) return;
      queued = waiting;
      void send({ type: "reviewBadge", waiting });
    }
    const enabled = () =>
      !disposed &&
      (active || peek) &&
      !waitReason &&
      route === location.pathname &&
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
        root.render(<Overlay box={box} view={view} review={!!reviewId} />);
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
      void send({ type: "analyze", position: snapshot, reviewId }).then(
        (reply) => {
          if (reviewId && epoch === generation) find();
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
        },
      );
    }
    function scan() {
      if (reviewId || route !== location.pathname) find();
      clearTimeout(debounce);
      debounce = 0;
      if (!allowedPage(location.href) || !board || historyState !== "ready") {
        stop();
        return;
      }
      const snap = readBoard(board);
      if (!snap) {
        stop();
        return;
      }
      const moves = notation(list);
      const offset = notationOffset(list);
      const fallback = () => explorerMoves(explorer);
      let state = tracker.update(
        snap,
        moves.length ? moves : fallback(),
        offset,
      );
      if (!state && moves.length) {
        const other = fallback();
        if (other.length) state = tracker.update(snap, other);
      }
      if (state) saveHistory(state);
      else ply = null;
      if (!enabled()) return;
      if (!state) {
        invalidate();
        show({ bottom: snap.bottom, error: "sync" });
        return;
      }
      display(state);
    }
    function schedule() {
      if (!allowedPage(location.href) || route !== location.pathname) {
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
      // Continuous animation/style events must not postpone a scan indefinitely.
      if (!debounce) debounce = window.setTimeout(scan, 110);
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
        historyVersion++;
        writeVersion++;
        historyState = "idle";
        lastSaved = "";
        ply = null;
        saveFailed = false;
        route = location.pathname;
        queueReview(false);
        cancelKey();
        active = peek = false;
        tracker.reset();
        stop();
      }
      const page = pageContext(location.href);
      if (!page) {
        mutations.disconnect();
        resize.disconnect();
        board = list = null;
        reviewId = undefined;
        waitReason = null;
        explorer = null;
        return;
      }
      const dialogs = document.querySelectorAll(
        "#game-over-modal > :not(style):not(script), #pause-modal > :not(style):not(script), #board-layout-chessboard .game-over-modal-shell-container",
      );
      const href =
        page?.kind === "review"
          ? (document
              .querySelector(
                '#board-layout-sidebar .eco-opening-component a[href*="/analysis/explorer"]',
              )
              ?.getAttribute("href") ?? null)
          : null;
      if (explorer !== href) {
        explorer = href;
        if (board) schedule();
      }
      const previousWait = waitReason;
      waitReason = null;
      let next: HTMLElement | null = null,
        moves: Element | null = null;
      let nextReview: string | undefined;
      const covered = [...dialogs].some(visible);
      if (page?.kind === "practice" && !covered) {
        const boards = document.querySelectorAll<HTMLElement>(selector);
        if (boards.length === 1) {
          next = boards.item(0);
          moves = document.querySelector(listSelector);
        }
      } else if (page?.kind === "review") {
        const ready = reviewBoard(page.id);
        if (typeof ready === "string") {
          waitReason = ready;
        } else {
          next = ready.board;
          moves = ready.list;
          nextReview = page.id;
        }
        // Keep tracking the final move underneath a result dialog.
        if (covered) waitReason = "dialog";
      }
      if (
        next === board &&
        moves === list &&
        reviewId === nextReview &&
        previousWait === waitReason
      )
        return;
      mutations.disconnect();
      resize.disconnect();
      if (
        next !== board ||
        reviewId !== nextReview ||
        previousWait !== waitReason
      ) {
        cancelKey();
        stop();
      }
      reviewId = nextReview;
      board = next;
      list = moves;
      if (!board) return;
      loadHistory();
      if (reviewId && queued && !waitReason) {
        queueReview(false);
        active = true;
      }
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
          attributeFilter: [
            "data-uci",
            "data-ply",
            "data-node",
            "data-figurine",
            "data-san",
            "class",
          ],
        });
      resize.observe(board);
      schedule();
    }
    const tree = new MutationObserver((changes) => {
      if (
        !board &&
        !waitReason &&
        route === location.pathname &&
        !allowedPage(location.href)
      )
        return;
      // Avoid rescanning the sidebar for every piece-animation style update.
      if (
        waitReason ||
        changes.some((change) => change.attributeName !== "style")
      )
        find();
    });
    tree.observe(document.documentElement, {
      childList: true,
      subtree: true,
      ...(pageContext(location.href)?.kind !== "practice" && {
        attributes: true,
        attributeFilter: [
          "href",
          "board-id",
          "aria-hidden",
          "hidden",
          "style",
          "class",
          "id",
        ],
      }),
    });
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
      find();
      if (waitReason) {
        queueReview(!queued);
        return;
      }
      if (!board) return;
      active = !active;
      if (active) {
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
          queueReview(false);
          active = false;
          stop();
        }
        return;
      }
      if (!e.repeat) find();
      if (
        e.repeat ||
        candidate ||
        e.altKey ||
        e.shiftKey ||
        e.metaKey ||
        interactive(e) ||
        (!board && !waitReason)
      )
        return;
      candidate = true;
      hold = window.setTimeout(() => {
        if (!candidate) return;
        candidate = false;
        if (!active && board) {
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
    // The Navigation API can fire before pushState has committed location.href.
    ctx.addEventListener(window, "wxt:locationchange", () =>
      ctx.setTimeout(find, 0),
    );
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
        queueReview(false);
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
        if (historyState !== "ready" || !snap || !tracker.sync(cmd.fen, snap)) {
          respond({ ok: false });
          return;
        }
        active = true;
        invalidate();
        scan();
      }
      if (cmd.type === "toggle") toggle();
      if (cmd.type === "refresh") {
        invalidate();
        scan();
      }
      if (cmd.type === "hide") {
        queueReview(false);
        active = false;
        cancelKey();
        stop();
      }
      respond({
        ok: true,
        present: !!board,
        active,
        queued,
        waitReason,
        sync: view?.error === "sync",
        ply,
        saveFailed,
        review: pageContext(location.href)?.kind === "review",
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
