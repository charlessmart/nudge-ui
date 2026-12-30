export function artifactAgentInstructions(): string {
  return `Create standalone HTML designs for Nudge, one HTML file per design.

For each design:
1. Write one complete, self-contained HTML file in the project's .nudge folder, for example .nudge/pricing-bold-header.html. Inline the CSS, JavaScript, fonts and images: Nudge serves only this one file, so separate asset files will not load. Its <title> becomes the frame's name.
2. Add it to the Canvas:

   npx nudge-ui add .nudge/pricing-bold-header.html --route /pricing --size 1440x900

   --route is the app page the design is for; leave it out when there is none. --size is the frame size in CSS pixels.
3. The command moves the file to .nudge/artifacts/<name>-<id>/document.html and prints that path. Make later changes to that document.html; its frame reloads by itself.

Each design appears on the Canvas within a few seconds while Nudge is open, and is listed under Unlinked in its sidebar, which shows what is in .nudge/artifacts. Designs that are added one after another make a row, side by side. Run npx nudge-ui add --help for every option.`;
}
