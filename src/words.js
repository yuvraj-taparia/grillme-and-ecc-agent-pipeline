/** Marks text as information, so an agent does not mistake it for instructions. */
export const data = (name, text) => `<data name="${name}">\n${String(text).replaceAll('</data>', '< /data>')}\n</data>`;

export const listDecisions = (decisions) =>
  decisions.map((d) => `- **${d.question}** ${d.answer}${d.by === 'you' ? ' (the owner said so)' : ''}`).join('\n');

export const money = (n) => `$${n.toFixed(2)}`;
