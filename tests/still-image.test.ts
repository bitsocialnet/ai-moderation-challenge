import { describe, expect, it } from "vitest";
import { isStillImage } from "../src/still-image.js";
const files = {
    jpeg1: "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAADAAMDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD5/ooooA//2Q==",
    png1: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAAC0lEQVR4nGNgwAcAAB4AAfb96ZYAAAAASUVORK5CYII=",
    png2: "iVBORw0KGgoAAAANSUhEUgAAAAMAAAADCAIAAADZSiLoAAAACGFjVEwAAAACAAAAAPONk3AAAAAaZmNUTAAAAAAAAAADAAAAAwAAAAAAAAAAAPoD6AAAAXpN3AAAAAtJREFUeJxjYMAHAAAeAAH2/emWAAAAGmZjVEwAAAABAAAAAwAAAAMAAAAAAAAAAAD6A+gAAJoJpwgAAAAbZmRBVAAAAAJ4nGP8//8/AwMDAwMDEwMMIFgAVCQDAwX5RRoAAAAASUVORK5CYII=",
    webp1: "UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoDAAMAAUAmJaQAA3AA/v02aAA=",
    webp2: "UklGRpQAAABXRUJQVlA4WAoAAAACAAAAAgAAAgAAQU5JTQYAAAAAAAAAAABBTk1GMAAAAAAAAAAAAAIAAAIAAPoAAAJWUDggGAAAADABAJ0BKgMAAwABQCYlpAADcAD+/TZoAEFOTUYwAAAAAAAAAAAAAgAAAgAA+gAAAFZQOCAYAAAANAEAnQEqAwADAAAAJiWkAANwAP789AAA",
    gif1: "R0lGODdhAwADAIEAAAAAAAAAAAAAAAAAACwAAAAAAwADAAAIBwABCBw4MCAAOw==",
    gif2: "R0lGODlhAwADAIEAAAAAAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAGQAAACwAAAAAAwADAAAIBwABCBw4MCAAIfkEABkAAAAsAAAAAAMAAwCB////AAAAAAAAAAAACAcAAQgcODAgADs="
} as const;
describe("still image admission", () => {
    for (const [id, data] of Object.entries(files)) {
        const check = (bytes: Buffer) =>
            isStillImage({
                type: "image",
                mimeType: "image/" + id.slice(0, -1),
                sha256: "",
                byteLength: bytes.length,
                data: bytes.toString("base64")
            });
        it(id, () => {
            const bytes = Buffer.from(data, "base64");
            expect(check(bytes)).toBe(id.endsWith("1"));
            expect(check(bytes.subarray(0, bytes.length - 1))).toBe(false);
            expect(check(Buffer.concat([bytes, bytes]))).toBe(false);
        });
    }
});
