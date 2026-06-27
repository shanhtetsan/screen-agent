export function getElementByIndex(map: Map<number, Element>, index: number): HTMLElement {
  const el = map.get(index);
  if (el === undefined) {
    throw new Error(`No element at index ${index}`);
  }
  if (!(el instanceof HTMLElement)) {
    throw new Error(`Element at index ${index} is not an HTMLElement`);
  }
  return el;
}
