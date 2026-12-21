// Contexte d'une question : une phrase d'introduction, puis eventuellement une
// sortie de commande (show interfaces, ipconfig, nslookup...). La sortie garde ses
// retours a la ligne et son alignement, en police a chasse fixe ; sur telephone,
// le bloc defile horizontalement plutot que de casser les lignes.
export default function ScenarioText({ text, className = '' }) {
    if (!text) return null;
    const value = String(text).replace(/\r\n/g, '\n').trim();
    if (!value.includes('\n')) return <span className={className}>{value}</span>;

    // Introduction = jusqu'a la premiere ligne vide (sinon la premiere ligne).
    const blank = value.indexOf('\n\n');
    const cut = blank >= 0 ? blank : value.indexOf('\n');
    const intro = value.slice(0, cut).trim();
    const output = value.slice(cut).replace(/^\n+/, '');

    return (
        <div className={className}>
            {intro && <p className="whitespace-pre-line">{intro}</p>}
            {output && (
                <pre className="mt-3 overflow-x-auto rounded-lg bg-ink-950 p-3 font-mono text-[12px] leading-relaxed text-ink-100 sm:text-[13px]">
                    {output}
                </pre>
            )}
        </div>
    );
}
