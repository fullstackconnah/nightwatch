import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { onNote, rowOneSpans, rowTwoLayout } from "./kiosk-board.ts";

describe("rowOneSpans: Today and Climate by climate-zone count", () => {
  it("0 zones: Today spans the row and Climate is absent", () => {
    assert.deepEqual(rowOneSpans(0), { today: 12, climate: 0, tileColumns: 0 });
  });
  it("1 zone: 7 / 5 with one tile column", () => {
    assert.deepEqual(rowOneSpans(1), { today: 7, climate: 5, tileColumns: 1 });
  });
  it("2 zones: 5 / 7 with two tile columns", () => {
    assert.deepEqual(rowOneSpans(2), { today: 5, climate: 7, tileColumns: 2 });
  });
  it("3 or more zones: 4 / 8 with three tile columns (4+ wrap)", () => {
    assert.deepEqual(rowOneSpans(3), { today: 4, climate: 8, tileColumns: 3 });
    assert.deepEqual(rowOneSpans(5), { today: 4, climate: 8, tileColumns: 3 });
  });
});

describe("rowTwoLayout: lights own a cell, switches another, scenes under Today (lights shape 4)", () => {
  const lay = (lights: number, switches: number, scenes = 2, sensors = 0) => rowTwoLayout({ lights, switches, scenes, sensors });
  const want = (lights: number, lightColumns: number, chips: number, chipColumns: number, side: number, sceneColumns: number, underToday: boolean) =>
    ({ lights, lightColumns, chips, chipColumns, side, sceneColumns, underToday });

  it("3 lights and switches: lights 12 in 3 columns, switches 12 in 4, scenes under Today", () => {
    assert.deepEqual(lay(3, 4), want(12, 3, 12, 4, 0, 0, true));
    assert.deepEqual(lay(3, 4, 2, 2), want(12, 3, 8, 3, 4, 2, true));
  });
  it("2 or 4 lights take 2 tile columns", () => {
    assert.deepEqual(lay(2, 4), want(12, 2, 12, 4, 0, 0, true));
    assert.deepEqual(lay(4, 4), want(12, 2, 12, 4, 0, 0, true));
  });
  it("1 light: lights 4, switches 8, side on the next row 12 wide", () => {
    assert.deepEqual(lay(1, 4), want(4, 1, 8, 3, 0, 0, true));
    assert.deepEqual(lay(1, 4, 5), want(4, 1, 8, 3, 12, 4, false));
  });
  it("0 lights: exactly the old board, scenes beside the switches", () => {
    assert.deepEqual(lay(0, 4), want(0, 0, 8, 3, 4, 2, false));
    assert.deepEqual(lay(0, 4, 0), want(0, 0, 12, 4, 0, 0, false));
    assert.deepEqual(lay(0, 0), want(0, 0, 0, 0, 12, 4, false));
    assert.deepEqual(lay(0, 0, 0), want(0, 0, 0, 0, 0, 0, false));
  });
  it("lights and no switches: lights 8 beside the side panel, or 12", () => {
    assert.deepEqual(lay(3, 0, 2, 1), want(8, 2, 0, 0, 4, 2, true));
    assert.deepEqual(lay(3, 0), want(12, 3, 0, 0, 0, 0, true));
    assert.deepEqual(lay(1, 0), want(12, 3, 0, 0, 0, 0, true));
  });
  it("4 scenes sit under Today; 5 stay beside Switches", () => {
    assert.deepEqual(lay(3, 4, 4), want(12, 3, 12, 4, 0, 0, true));
    assert.deepEqual(lay(3, 4, 5), want(12, 3, 8, 3, 4, 2, false));
  });
});

describe("onNote: the count beside a cell heading", () => {
  it("counts on of total", () => {
    assert.equal(onNote([{ on: true }, { on: false }, { on: true }]), "2 of 3 on");
  });
});
