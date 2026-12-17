function escapePdfText(value) {
  return String(value ?? "")
    .normalize("NFKD")
    .replace(/[^\x20-\x7E]/g, "?")
    .replace(/[\\()]/g, "\\$&");
}

function wrapLine(value, width = 92) {
  const text = String(value ?? "").replace(/\s+/g, " ").trim();
  if (!text) return [""];
  const words = text.split(" ");
  const lines = [];
  let current = "";
  for (const word of words) {
    if (current && `${current} ${word}`.length > width) {
      lines.push(current);
      current = word;
    } else current = current ? `${current} ${word}` : word;
  }
  if (current) lines.push(current);
  return lines;
}

function createPdf(lines, title = "Atlas Report") {
  const bodyLines = lines.flatMap((line) => wrapLine(line));
  const pageBodies = [];
  for (let index = 0; index < bodyLines.length || index === 0; index += 50) {
    pageBodies.push(bodyLines.slice(index, index + 50));
  }
  const pageCount = pageBodies.length;
  const fontId = 3 + pageCount * 2;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "",
  ];
  const pageIds = pageBodies.map((_page, index) => 3 + index * 2);
  objects[1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(" ")}] /Count ${pageCount} >>`;
  pageBodies.forEach((pageBody, index) => {
    const pageId = pageIds[index];
    const streamId = pageId + 1;
    const pageLines = [title, `Page ${index + 1} of ${pageCount}`, "", ...pageBody];
    const commands = ["BT", "/F1 10 Tf", "50 790 Td", "14 TL"];
    pageLines.forEach((line, lineIndex) => {
      if (lineIndex === 0) commands.push("/F1 16 Tf");
      else if (lineIndex === 1) commands.push("/F1 9 Tf");
      else if (lineIndex === 2) commands.push("/F1 10 Tf");
      commands.push(`(${escapePdfText(line)}) Tj`);
      if (lineIndex !== pageLines.length - 1) commands.push("T*");
    });
    commands.push("ET");
    const stream = commands.join("\n");
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${streamId} 0 R >>`);
    objects.push(`<< /Length ${Buffer.byteLength(stream, "ascii")} >>\nstream\n${stream}\nendstream`);
  });
  objects.push("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>");
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (let index = 0; index < objects.length; index += 1) {
    offsets.push(Buffer.byteLength(pdf, "ascii"));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xrefOffset = Buffer.byteLength(pdf, "ascii");
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return Buffer.from(pdf, "ascii");
}

module.exports = { createPdf };
