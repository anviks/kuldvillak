import type { Board, Category } from "@kuldvillak/shared";

const VALUES = [100, 200, 300, 400, 500];

/**
 * The ready-made board every installation ships with, so the app is playable
 * before anyone has written a question.
 *
 * Clues are ordered easiest first: row order is value order, and categories are
 * played top down, so a board whose difficulty does not climb makes for a flat
 * game.
 */
function category(
    id: string,
    title: string,
    rows: [string, string][],
): Category {
    return {
        id,
        title,
        round: 0,
        clues: rows.map(([question, answer], i) => ({
            id: `${id}-${i}`,
            value: VALUES[i] ?? (i + 1) * 100,
            question,
            answer,
        })),
    };
}

export const PLACEHOLDER_BOARD: Board = {
    id: "sample",
    title: "Näidismäng",
    // The ready-made board demonstrates the final round too, so the feature
    // is reachable without authoring anything.
    final: {
        category: "Eesti loodus",
        question: "Eesti riigilind",
        answer: "Mis on suitsupääsuke?",
    },
    categories: [
        category("geo", "Geograafia", [
            ["Eesti pealinn", "Mis on Tallinn?"],
            ["Eesti suurim saar", "Mis on Saaremaa?"],
            ["Eesti kõrgeim tipp, 318 meetrit", "Mis on Suur Munamägi?"],
            ["Eesti pikim jõgi, 162 kilomeetrit", "Mis on Võhandu jõgi?"],
            ["Eesti sügavaim järv, 38 meetrit", "Mis on Rõuge Suurjärv?"],
        ]),
        category("hist", "Ajalugu", [
            ["Eesti Vabariik kuulutati välja sellel aastal", "Mis on 1918?"],
            ["Taasiseseisvumise aasta", "Mis on 1991?"],
            [
                "Sellel aastal liitus Eesti nii NATO kui Euroopa Liiduga",
                "Mis on 2004?",
            ],
            ["Tartu rahu sõlmimise aasta", "Mis on 1920?"],
            [
                "Esimene üldlaulupidu peeti 1869. aastal selles linnas",
                "Mis on Tartu?",
            ],
        ]),
        category("kultuur", "Kultuur", [
            ['"Kevade" autor', "Kes on Oskar Luts?"],
            ["Laulupidude toimumispaik Tallinnas", "Mis on lauluväljak?"],
            ['"Tõde ja õigus" autor', "Kes on Anton Hansen Tammsaare?"],
            [
                "Helilooja, kelle tintinnabuli-stiil tegi ta maailmakuulsaks",
                "Kes on Arvo Pärt?",
            ],
            ['Romaani "Rehepapp" autor', "Kes on Andrus Kivirähk?"],
        ]),
        category("teadus", "Teadus", [
            ["Vee keemiline valem", "Mis on H2O?"],
            ["Päikesele lähim planeet", "Mis on Merkuur?"],
            ["Keemiline element sümboliga Fe", "Mis on raud?"],
            ["Nii palju luid on täiskasvanud inimese kehas", "Mis on 206?"],
            [
                "Eestis sündinud loodusteadlane, keda peetakse embrüoloogia rajajaks",
                "Kes on Karl Ernst von Baer?",
            ],
        ]),
        category("sport", "Sport", [
            [
                "Nii palju mängijaid on korvpallis korraga väljakul ühest võistkonnast",
                "Mis on viis?",
            ],
            [
                "Kettaheitja, kes võitis 2008. aasta Pekingi olümpial kulla",
                "Kes on Gerd Kanter?",
            ],
            ["Eesti kõigi aegade kuulsaim maletaja", "Kes on Paul Keres?"],
            [
                "Maadleja, kes võitis 1936. aasta Berliini olümpial kaks kuldmedalit",
                "Kes on Kristjan Palusalu?",
            ],
            [
                "Suusataja, kes võitis 2006. aasta Torino olümpial kaks kuldmedalit",
                "Kes on Kristina Šmigun-Vähi?",
            ],
        ]),
    ],
};
