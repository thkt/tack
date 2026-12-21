const MEDIA_FILE = /\.(png|jpe?g|webp|mp4|webm)$/i;

const PNG = Uint8Array.fromHex("89504e470d0a1a0a");
const JPEG = Uint8Array.fromHex("ffd8ff");
const WEBM = Uint8Array.fromHex("1a45dfa3");

export function isCaptureMedia(name: string, bytes: Buffer): boolean {
  if (bytes.length <= 12) return false;
  switch (MEDIA_FILE.exec(name)?.[1].toLowerCase()) {
    case "png":
      return bytes.subarray(0, PNG.length).equals(PNG);
    case "jpg":
    case "jpeg":
      return bytes.subarray(0, JPEG.length).equals(JPEG);
    case "webp":
      return (
        bytes.toString("ascii", 0, 4) === "RIFF" &&
        bytes.toString("ascii", 8, 12) === "WEBP"
      );
    case "mp4":
      return bytes.toString("ascii", 4, 8) === "ftyp";
    case "webm":
      return bytes.subarray(0, WEBM.length).equals(WEBM);
    default:
      return false;
  }
}
