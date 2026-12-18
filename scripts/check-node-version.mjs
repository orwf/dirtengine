const [major, minor] = process.versions.node.split(".").map(Number);

// Match the Node range required by Vite 8 and its Rolldown build tool.
const supported =
  (major === 20 && minor >= 19) ||
  (major >= 22 && (major > 22 || minor >= 12));

if (!supported) {
  console.error(
    [
      "",
      `Unsupported Node.js version: v${process.versions.node}`,
      "DirtEngine requires Node.js ^20.19.0 or >=22.12.0.",
      "Node.js 24 LTS is recommended.",
      "Install it from https://nodejs.org/en/download/ and restart your terminal.",
      "",
    ].join("\n"),
  );
  process.exit(1);
}
