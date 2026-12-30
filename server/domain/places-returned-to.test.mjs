import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { createPlaces } from "../../src/components/navigation/places.ts";

const go = (places, key, address, extra = {}) => {
  const [path, query] = address.split("?");
  return places.arrive({ key, path, search: query ? `?${query}` : "", type: "PUSH", fresh: false, ...extra });
};

test("the browser's Back finds the list where it was left", () => {
  const places = createPlaces();
  go(places, "a", "/app/sales/orders?page=3");
  places.here().top = 420;
  places.here().row = { name: "SO-9", index: 12 };
  assert.equal(go(places, "b", "/app/sales/orders/SO-9").back, false);
  const { place, back } = go(places, "a", "/app/sales/orders?page=3", { type: "POP" });
  assert.equal(back, true);
  assert.deepEqual([place.top, place.row.name], [420, "SO-9"]);
});

test("a record's back link leads to the list with its filters, and to the same place", () => {
  const places = createPlaces();
  go(places, "a", "/app/sales/orders");
  // A filter changes the address of the same page: no new place.
  assert.equal(go(places, "a2", "/app/sales/orders?status=draft", { type: "REPLACE" }).back, false);
  places.here().top = 300;
  assert.equal(places.addressOf("/app/sales/orders"), "/app/sales/orders?status=draft");
  go(places, "b", "/app/sales/orders/SO-1");
  go(places, "c", "/app/sales/shipments/DN-1");
  assert.equal(places.addressOf("/app/sales/orders"), "/app/sales/orders?status=draft");
  const { place, back } = go(places, "d", "/app/sales/orders?status=draft");
  assert.equal(back, true);
  assert.equal(place.top, 300);
});

test("a page chosen in the menu starts at its top, with no filters of an earlier visit", () => {
  const places = createPlaces();
  go(places, "a", "/app/sales/orders?status=draft");
  places.here().top = 300;
  go(places, "b", "/app/sales/orders/SO-1");
  const { place, back } = go(places, "c", "/app/sales/orders?status=draft", { fresh: true });
  assert.deepEqual([back, place.top], [false, 0]);
  go(places, "d", "/app/procurement/orders", { fresh: true });
  go(places, "e", "/app/procurement/orders/PO-1");
  assert.equal(places.addressOf("/app/sales/orders"), "/app/sales/orders");
  assert.equal(places.addressOf("/app/inventory/returns/requests?returnType=customer"), "/app/inventory/returns/requests?returnType=customer");
});

test("a redirect is not a step of its own, and signing out forgets every place", () => {
  const places = createPlaces();
  go(places, "a", "/app/master-data/items?q=cup");
  go(places, "b", "/app/old/items/1");
  go(places, "c", "/app/master-data/items/1", { type: "REPLACE" });
  assert.equal(places.here().from.path, "/app/master-data/items");
  places.clear();
  assert.equal(places.addressOf("/app/master-data/items"), "/app/master-data/items");
  assert.equal(go(places, "a", "/app/master-data/items?q=cup", { type: "POP" }).back, false);
});

test("a list finds its search again on the way back, and starts anew from the menu", () => {
  const places = createPlaces();
  const list = { key: "a", path: "/app/master-data/items", search: "", type: "PUSH", fresh: true };
  assert.equal(places.keptFor(list), undefined);
  places.arrive(list);
  places.here().kept.set("query", "cup");
  go(places, "b", "/app/master-data/items/1");
  // The list is drawn before its arrival is recorded, or after when it loads late.
  assert.equal(places.keptFor({ ...list, type: "POP" }).get("query"), "cup");
  assert.equal(places.keptFor({ ...list, key: "c", fresh: false }).get("query"), "cup");
  assert.equal(places.keptFor({ ...list, key: "c" }), undefined);
  places.arrive({ ...list, key: "c", fresh: false });
  assert.equal(places.keptFor(list).get("query"), "cup");
});

test("places stay in memory: no record name is written to browser storage", () => {
  for (const file of ["places.ts", "usePlaceMemory.ts"]) {
    assert.doesNotMatch(readFileSync(new URL(`../../src/components/navigation/${file}`, import.meta.url), "utf8"), /localStorage|sessionStorage/, file);
  }
});

test("a record opened from a list steps to the ones above and below it", () => {
  const places = createPlaces();
  const record = (id, index) => ({ path: `/app/sales/orders/${id}`, to: `/app/sales/orders/${id}?returnTo=x`, name: id, index });
  go(places, "a", "/app/sales/orders?page=2");
  places.here().records = [record("SO-1", 0), record("SO-2", 1), record("SO-3", 2)];
  // Known while the page is drawn, before its arrival is recorded, and after.
  assert.equal(places.stepsFrom("/app/sales/orders/SO-2").next.name, "SO-3");
  go(places, "b", "/app/sales/orders/SO-2");
  const { previous, next } = places.stepsFrom("/app/sales/orders/SO-2");
  assert.deepEqual([previous.name, next.name], ["SO-1", "SO-3"]);
  places.stepTo(next);
  go(places, "c", "/app/sales/orders/SO-3", { type: "REPLACE" });
  assert.equal(places.stepsFrom("/app/sales/orders/SO-3").next, undefined);
  const { place, back } = go(places, "a", "/app/sales/orders?page=2", { type: "POP" });
  assert.deepEqual([back, place.row.name], [true, "SO-3"]);
  // A record the list does not hold has no neighbours.
  assert.equal(places.stepsFrom("/app/master-data/items/1"), null);
});
