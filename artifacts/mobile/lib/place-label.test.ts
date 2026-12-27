import assert from "node:assert/strict";
import { test } from "node:test";
import { bookedAddress, cleanAddress, LOCATING, PINNED_SPOT, placeLabel, searchNote } from "./place-label";

test("a plus code never shows, and the town is always kept", () => {
  assert.equal(
    placeLabel({ name: "8F5G+2X", street: "San Luis Amado Boundary Rd", district: "San Luis", city: "Pudtol" }),
    "San Luis Amado Boundary Rd, San Luis, Pudtol",
  );
  assert.equal(
    placeLabel({ name: "Rizal Hall", street: "Rizal St", district: "Poblacion", city: "Pudtol" }),
    "Rizal Hall, Rizal St, Pudtol",
    "at most three parts",
  );
  assert.equal(placeLabel({ name: "Rizal St", street: "rizal st ", city: null, subregion: "Luna" }), "Rizal St, Luna");
  assert.equal(placeLabel({ name: "6PH58F5G+2X", street: "Rizal St" }), "Rizal St");
});

test("only a town left, or nothing: a pinned spot, never numbers", () => {
  assert.equal(placeLabel({ name: "8F5G+2X", city: "Pudtol" }), "Pinned spot in Pudtol");
  assert.equal(placeLabel({ name: "8F5G+2X Pudtol", city: "Pudtol" }), "Pinned spot in Pudtol");
  assert.equal(placeLabel({ name: "8f5g+2xq" }), PINNED_SPOT);
  assert.equal(placeLabel({}), PINNED_SPOT);
  assert.equal(placeLabel(null), PINNED_SPOT);
});

test("Google's \"Unnamed Road\" is no name: the app's own words come", () => {
  assert.equal(
    placeLabel({ name: "Unnamed Road", street: "Unnamed Road", district: null, city: "Pudtol" }),
    "Pinned spot in Pudtol",
  );
  assert.equal(placeLabel({ name: "8F5G+2X", street: "UNNAMED ROAD", city: null, subregion: "Luna" }), "Pinned spot in Luna");
  assert.equal(placeLabel({ name: "8F5G+2X unnamed road" }), PINNED_SPOT);
  assert.equal(placeLabel({ name: "Unnamed Road", district: "San Luis", city: "Pudtol" }), "San Luis, Pudtol");
  assert.equal(cleanAddress("Unnamed Road, San Luis, Pudtol"), "San Luis, Pudtol", "a trip saved before");
  assert.equal(cleanAddress("unnamed road"), PINNED_SPOT);
  assert.equal(placeLabel({ name: "Unnamed Road Eatery", city: "Pudtol" }), "Unnamed Road Eatery, Pudtol", "a real name");
});

test("a saved \"Unnamed Road, Luna\" is a spot in Luna, not the whole town", () => {
  assert.equal(cleanAddress("Unnamed Road, Luna"), "Pinned spot in Luna");
  assert.equal(cleanAddress("8F5G+2X Unnamed Road, Luna"), "Pinned spot in Luna");
  assert.equal(cleanAddress("8F5G+2X, UNNAMED ROAD, Luna, Luna"), "Pinned spot in Luna");
  // A place with a name keeps it, also at a road without one.
  assert.equal(cleanAddress("Public Market, Unnamed Road"), "Public Market");
  assert.equal(cleanAddress("Public Market, Unnamed Road, Luna"), "Public Market, Luna");
  assert.equal(cleanAddress("Luna"), "Luna");
});

test("the province that the released app saved with it does not hide that it is a spot", () => {
  assert.equal(cleanAddress("Unnamed Road, Apayao, Luna"), "Pinned spot in Luna");
  assert.equal(cleanAddress("8F5G+2X Unnamed Road, apayao, Luna"), "Pinned spot in Luna");
  assert.equal(cleanAddress("Unnamed Road, San Luis, Apayao"), "Pinned spot in San Luis");
  assert.equal(cleanAddress("Unnamed Road, Apayao"), "Pinned spot in Apayao", "all that is known");
  assert.equal(bookedAddress("Unnamed Road, Apayao, Luna"), "Pinned spot in Luna", "Book again sends it");
  // Two parts besides the province name the place well enough, and stay as they are.
  assert.equal(cleanAddress("Unnamed Road, San Luis, Pudtol"), "San Luis, Pudtol");
  assert.equal(cleanAddress("Unnamed Road, San Luis, Pudtol, Apayao"), "San Luis, Pudtol, Apayao");
  // So does every address that begins with a name.
  for (const address of ["Apayao, Luna", "Pudtol, Apayao", "Public Market, Apayao, Luna", "Apayao State College, Apayao", "Apayao"]) {
    assert.equal(cleanAddress(address), address);
  }
  assert.equal(cleanAddress("Public Market, Unnamed Road, Apayao"), "Public Market, Apayao");
});

test("the driver does not read \"Unnamed Road\" either", () => {
  assert.equal(bookedAddress("Pinned spot in Pudtol"), "Pinned spot in Pudtol");
  assert.equal(bookedAddress("Unnamed Road, Pudtol"), "Pinned spot in Pudtol");
  assert.equal(bookedAddress("Unnamed Road, San Luis, Pudtol"), "San Luis, Pudtol");
  assert.equal(bookedAddress("Unnamed Road"), PINNED_SPOT);
});

test("stored addresses read well too", () => {
  assert.equal(cleanAddress("69RF+R25, San Luis Amado Boundary Road, Apayao"), "San Luis Amado Boundary Road, Apayao");
  assert.equal(cleanAddress("8F5G+2X Pudtol, Apayao"), "Pudtol, Apayao");
  assert.equal(cleanAddress(" Pudtol Municipal Hall "), "Pudtol Municipal Hall");
  assert.equal(cleanAddress("Pudtol, Pudtol, Apayao"), "Pudtol, Apayao");
  assert.equal(cleanAddress("8F5G+2X"), PINNED_SPOT);
  assert.equal(cleanAddress("18.28510, 121.37120"), PINNED_SPOT, "older apps saved the numbers");
});

test("nothing stored stays empty, so the screen can use its own words", () => {
  assert.equal(cleanAddress(""), "");
  assert.equal(cleanAddress(null), "");
  assert.equal(cleanAddress(undefined), "");
});

test("a real name is never taken for a plus code", () => {
  for (const name of ["C+ Store", "12, Rizal St", "Purok 4+5, Luna"]) assert.equal(cleanAddress(name), name);
});

test("a ride booked before the name arrived is not booked to 'Locating…'", () => {
  assert.equal(bookedAddress(LOCATING), PINNED_SPOT);
  assert.equal(bookedAddress("Pudtol Municipal Hall"), "Pudtol Municipal Hall");
});

test("an empty search says what to do", () => {
  assert.equal(searchNote({ predictions: [], unavailable: false }), "No place found. Tap the map instead.");
  assert.equal(
    searchNote({ predictions: [], unavailable: true }),
    "Search is not working right now. Tap the map instead.",
  );
  assert.equal(searchNote({ predictions: [{}], unavailable: false }), null);
  assert.equal(searchNote(null), null, "still searching");
});
