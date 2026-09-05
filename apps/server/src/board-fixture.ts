import type { Board, Category } from "@kuldvillak/shared";

const VALUES = [100, 200, 300, 400, 500];

/**
 * Placeholder content for the walking skeleton. Boards become editable and
 * SQLite-backed in a later milestone; nothing else in the server should
 * assume this shape beyond the Board type.
 */
function category(
    id: string,
    title: string,
    rows: [string, string][],
): Category {
    return {
        id,
        title,
        clues: rows.map(([question, answer], i) => ({
            id: `${id}-${i}`,
            value: VALUES[i] ?? (i + 1) * 100,
            question,
            answer,
        })),
    };
}

export const PLACEHOLDER_BOARD: Board = {
    id: "placeholder",
    title: "Näidismäng",
    categories: [
        category("geo", "Geograafia", [
            ["Eesti pikim jõgi", "Mis on Pärnu jõgi?"],
            ["Eesti suurim saar", "Mis on Saaremaa?"],
            ["Eesti kõrgeim tipp", "Mis on Suur Munamägi?"],
            ["Peipsi järve teine kaldariik", "Mis on Venemaa?"],
            ["Eesti sügavaim järv", "Mis on Rõuge Suurjärv?"],
        ]),
        category("hist", "Ajalugu", [
            ["Eesti Vabariigi väljakuulutamise aasta", "Mis on 1918?"],
            ["Laulva revolutsiooni kümnend", "Mis on 1980ndad?"],
            ["Taasiseseisvumise aasta", "Mis on 1991?"],
            ["Eesti liitus Euroopa Liiduga sel aastal", "Mis on 2004?"],
            ["Tartu rahu sõlmimise aasta", "Mis on 1920?"],
        ]),
        category("kultuur", "Kultuur", [
            ['"Kevade" autor', "Kes on Oskar Luts?"],
            [
                'Eesti tuntuim helilooja, "Spiegel im Spiegel"',
                "Kes on Arvo Pärt?",
            ],
            ["Üldlaulupeo toimumiskoht Tallinnas", "Mis on lauluväljak?"],
            ['"Tõde ja õigus" autor', "Kes on A. H. Tammsaare?"],
            [
                "Eesti esimene Oscari nominatsioon animafilmis",
                'Mis on "Vanamehe film"?',
            ],
        ]),
        category("teadus", "Teadus", [
            ["Vee keemiline valem", "Mis on H2O?"],
            ["Planeet Päikesele lähim", "Mis on Merkuur?"],
            ["Inimese luude arv täiskasvanuna", "Mis on 206?"],
            ["Element sümboliga Fe", "Mis on raud?"],
            ["Valguse kiirus vaakumis, ümardatult", "Mis on 300 000 km/s?"],
        ]),
        category("sport", "Sport", [
            ["Eesti populaarseim talispordiala", "Mis on suusatamine?"],
            ["Kettaheite olümpiavõitja 2000 ja 2004", "Kes on Gerd Kanter?"],
            [
                "Korvpallis on väljakul korraga nii mitu mängijat võistkonnast",
                "Mis on viis?",
            ],
            ["Kristjan Palusalu spordiala", "Mis on maadlus?"],
            ["Eesti maleajaloo suurim nimi", "Kes on Paul Keres?"],
        ]),
    ],
};
