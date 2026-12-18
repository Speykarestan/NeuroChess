// Both running games and replays use the same board on /game/<id>.
const boardSelector = "wc-chess-board#board-single";
const listSelector =
  ':is(wc-simple-move-list,wc-move-list)[board-id="board-single"]';
const analysisSelector =
  '#board-layout-sidebar .game-icons-container-component a[href*="/analysis/game/live/"]';

export function visible(node: Element) {
  return (
    !node.closest('[hidden],[aria-hidden="true"]') &&
    node.getClientRects().length > 0 &&
    getComputedStyle(node).visibility === "visible"
  );
}

export function reviewBoard(id: string) {
  const boards = [
    ...document.querySelectorAll<HTMLElement>(boardSelector),
  ].filter(visible);
  const board = boards[0];
  if (boards.length !== 1 || !board) return "loading";

  // During in-place navigation a previous game's shortcut may still be mounted.
  // Running games usually have no shortcut.
  const links = [
    ...document.querySelectorAll<HTMLAnchorElement>(analysisSelector),
  ];
  if (
    links.some(
      (link) =>
        link.origin !== location.origin ||
        link.pathname !== "/analysis/game/live/" + id,
    )
  )
    return "loading";

  const lists = [...document.querySelectorAll(listSelector)];
  const list = lists.find(visible) ?? lists[0] ?? null;
  return { board, list };
}
