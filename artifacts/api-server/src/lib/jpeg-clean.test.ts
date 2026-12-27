import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_PHOTO_MAX_BYTES } from "@workspace/db/schema";
import { cleanJpeg } from "./jpeg-clean";
import { EXIF_GPS, EXIF_ORIENTATION, segment, testJpeg } from "./jpeg-test-kit";

const ok = (input: Buffer) => {
  const result = cleanJpeg(input);
  if (!result.ok) assert.fail(`refused: ${result.code}`);
  return result;
};
const refusedAs = (input: Buffer, code: string) => assert.deepEqual(cleanJpeg(input), { ok: false, code });

/** Every marker in the file with its payload, the picture data left out. */
function markers(file: Buffer): string[] {
  const found: string[] = [];
  for (let i = 2; i < file.length - 1; ) {
    if (file[i] !== 0xff || file[i + 1] === 0 || (file[i + 1]! >= 0xd0 && file[i + 1]! <= 0xd7)) {
      i += 1;
      continue;
    }
    found.push(file[i + 1]!.toString(16));
    i += file[i + 1] === 0xd9 ? 2 : 2 + file.readUInt16BE(i + 2);
  }
  return found;
}

test("GPS EXIF, XMP, maker data, comments and the thumbnail are gone from the bytes", () => {
  const thumbnail = testJpeg({ width: 16, height: 12 });
  const dirty = testJpeg({
    before: [
      segment(0xe0, "JFIF\0\x01\x01\0\0\x01\0\x01\0\0"),
      segment(0xe1, Buffer.concat([Buffer.from(EXIF_GPS, "latin1"), thumbnail])),
      segment(0xe1, "http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>exif:GPSLatitude=18,22.5N</x:xmpmeta>"),
      segment(0xe2, "MPF\0second picture index"),
      segment(0xed, "Photoshop 3.0\0city=Luna"),
      segment(0xef, "vendor-secret"),
      segment(0xfe, "comment: home of Maria"),
    ],
  });
  assert.ok(dirty.includes("GPSLatitude"));
  const { bytes, width, height } = ok(dirty);
  for (const secret of ["Exif", "GPS", "xmpmeta", "ns.adobe.com", "MPF", "Photoshop", "Luna", "vendor-secret", "Maria", "JFIF"]) {
    assert.ok(!bytes.includes(secret), secret);
  }
  assert.deepEqual(markers(bytes), ["db", "c0", "c4", "da", "d9"]);
  assert.deepEqual([width, height], [640, 480]);
  assert.deepEqual(bytes, testJpeg(), "the picture itself is not changed");
});

test("a comment or EXIF between two scans is dropped too", () => {
  const { bytes } = ok(testJpeg({ progressive: true, betweenScans: [segment(0xfe, "hidden here"), segment(0xe1, EXIF_GPS)] }));
  assert.ok(!bytes.includes("hidden here") && !bytes.includes("GPSLatitude"));
  assert.deepEqual(bytes, testJpeg({ progressive: true }));
});

test("the turn-the-picture tag goes, so width and height are the stored ones", () => {
  const { bytes, width, height } = ok(testJpeg({ before: [segment(0xe1, EXIF_ORIENTATION)] }));
  assert.ok(!bytes.includes("Exif"));
  assert.deepEqual([width, height], [640, 480]);
});

test("the colour profile and the Adobe colour marker are kept; extra bytes behind Adobe are not", () => {
  const icc = [segment(0xe2, "ICC_PROFILE\0\x01\x02part-one"), segment(0xe2, "ICC_PROFILE\0\x02\x02part-two")];
  const adobe = "Adobe\0\x64\0\0\0\0\x01";
  const { bytes } = ok(testJpeg({ before: [...icc, segment(0xee, `${adobe}GPS 18.37 121.25`)] }));
  assert.deepEqual(bytes, testJpeg({ before: [...icc, segment(0xee, adobe)] }));
});

test("a progressive photo keeps every scan, stuffed bytes and restart markers", () => {
  const photo = testJpeg({ progressive: true });
  const { bytes, width, height } = ok(photo);
  assert.deepEqual(bytes, photo);
  assert.deepEqual(markers(bytes), ["db", "c2", "c4", "da", "c4", "da", "da", "d9"]);
  assert.ok(bytes.includes(Buffer.from([0xff, 0x00])) && bytes.includes(Buffer.from([0xff, 0xd0])));
  assert.deepEqual([width, height], [640, 480]);
});

test("bytes after the end marker are dropped: a second picture, a video, text", () => {
  const { bytes } = ok(Buffer.concat([testJpeg(), testJpeg({ width: 99 }), Buffer.from("ftypmp42 GPS")]));
  assert.deepEqual(bytes, testJpeg());
});

test("fill bytes before a marker are allowed", () => {
  const { bytes } = ok(testJpeg({ before: [Buffer.from([0xff, 0xff])] }));
  assert.deepEqual(bytes, testJpeg());
});

test("PNG, HEIC, a web page and other files are refused whatever they are called", () => {
  for (const file of [
    Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01", "latin1"),
    Buffer.from("\0\0\0\x18ftypheic\0\0\0\0", "latin1"),
    Buffer.from("GIF89a\x01\0\x01\0", "latin1"),
    Buffer.from("<html><script>alert(1)</script></html>"),
    Buffer.from([0xff, 0xd8]),
  ]) {
    refusedAs(file, "PHOTO_TYPE_UNSUPPORTED");
  }
  refusedAs(Buffer.alloc(0), "PHOTO_INVALID");
});

test("a file that only starts like a JPEG is refused", () => {
  refusedAs(Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.from("<script>alert(1)</script>")]), "PHOTO_INVALID");
  refusedAs(Buffer.concat([Buffer.from([0xff, 0xd8]), segment(0xe1, EXIF_GPS), Buffer.from([0xff, 0xd9])]), "PHOTO_INVALID");
});

test("a photo cut off at any point is refused, never a crash", () => {
  const photo = testJpeg({ progressive: true, before: [segment(0xe1, EXIF_GPS)] });
  for (let length = 3; length < photo.length; length += 1) {
    const result = cleanJpeg(photo.subarray(0, length));
    assert.ok(!result.ok && result.code === "PHOTO_INVALID", `cut at ${length}`);
  }
});

test("no frame, no picture data, two frames or a kind no phone shows is refused", () => {
  refusedAs(testJpeg({ frame: null }), "PHOTO_INVALID");
  refusedAs(testJpeg({ scans: [] }), "PHOTO_INVALID");
  refusedAs(testJpeg({ scans: [Buffer.alloc(0)] }), "PHOTO_INVALID");
  refusedAs(testJpeg({ betweenScans: [segment(0xc0, Buffer.from([8, 0, 9, 0, 9, 1, 1, 0x11, 0]))], progressive: true }), "PHOTO_INVALID");
  refusedAs(testJpeg({ frame: 0xc3 }), "PHOTO_INVALID"); // lossless
  refusedAs(testJpeg({ frame: 0xc9 }), "PHOTO_INVALID"); // arithmetic coding
  refusedAs(testJpeg({ height: 0 }), "PHOTO_INVALID");
});

test("over 2048 pixels or over 600 KB after cleaning is too large; exactly at the limit is fine", () => {
  assert.equal(ok(testJpeg({ width: 2048, height: 2048 })).width, 2048);
  refusedAs(testJpeg({ width: 2049 }), "PHOTO_TOO_LARGE");
  refusedAs(testJpeg({ height: 2049 }), "PHOTO_TOO_LARGE");

  const base = testJpeg({ scans: [Buffer.from([1])] }).length - 1;
  assert.equal(ok(testJpeg({ scans: [Buffer.alloc(CHAT_PHOTO_MAX_BYTES - base, 1)] })).bytes.length, CHAT_PHOTO_MAX_BYTES);
  refusedAs(testJpeg({ scans: [Buffer.alloc(CHAT_PHOTO_MAX_BYTES - base + 1, 1)] }), "PHOTO_TOO_LARGE");
  // What is removed does not count: 700 KB received, small after cleaning.
  const metadata = Array.from({ length: 11 }, () => segment(0xe1, Buffer.alloc(65_000, 1)));
  assert.deepEqual(ok(testJpeg({ before: metadata })).bytes, testJpeg());
});
