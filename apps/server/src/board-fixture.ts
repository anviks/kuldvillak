import {
    DEFAULT_TIMERS,
    valueForRow,
    type Board,
    type Category,
} from "@kuldvillak/shared";

/**
 * The ready-made board every installation ships with, so the app is playable
 * before anyone has written a question.
 *
 * It deliberately exercises all three stages -- a first round, a second at
 * doubled values, and a final clue -- because a sample that only covers the
 * opening round leaves the round break and the wagering round unreachable
 * without authoring a board first.
 *
 * Clues are ordered easiest first: row order is value order, and categories are
 * played top down, so a board whose difficulty does not climb makes for a flat
 * game.
 */
function category(
    id: string,
    title: string,
    round: number,
    rows: [string, string][],
): Category {
    return {
        id,
        title,
        round,
        // Derived, never written down: the second round doubles the first, and
        // that ladder should live in exactly one place.
        clues: rows.map(([question, answer], i) => ({
            id: `${id}-${i}`,
            value: valueForRow(i, round),
            question,
            answer,
        })),
    };
}

export const PLACEHOLDER_BOARD: Board = {
    id: "sample",
    title: "Näidismäng",
    timers: DEFAULT_TIMERS,
    final: {
        category: "Eesti loodus",
        question: "Eesti riigilind",
        answer: "Mis on suitsupääsuke?",
    },
    categories: [
        category("geo", "Geograafia", 0, [
            ["Eesti pealinn", "Mis on Tallinn?"],
            ["Eesti suurim saar", "Mis on Saaremaa?"],
            ["Eesti kõrgeim tipp, 318 meetrit", "Mis on Suur Munamägi?"],
            ["Eesti pikim jõgi, 162 kilomeetrit", "Mis on Võhandu jõgi?"],
            ["Eesti sügavaim järv, 38 meetrit", "Mis on Rõuge Suurjärv?"],
        ]),
        category("hist", "Ajalugu", 0, [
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
        category("kultuur", "Kultuur", 0, [
            ['"Kevade" autor', "Kes on Oskar Luts?"],
            ["Laulupidude toimumispaik Tallinnas", "Mis on lauluväljak?"],
            ['"Tõde ja õigus" autor', "Kes on Anton Hansen Tammsaare?"],
            [
                "Helilooja, kelle tintinnabuli-stiil tegi ta maailmakuulsaks",
                "Kes on Arvo Pärt?",
            ],
            ['Romaani "Rehepapp" autor', "Kes on Andrus Kivirähk?"],
        ]),
        category("teadus", "Teadus", 0, [
            ["Vee keemiline valem", "Mis on H2O?"],
            ["Päikesele lähim planeet", "Mis on Merkuur?"],
            ["Keemiline element sümboliga Fe", "Mis on raud?"],
            ["Nii palju luid on täiskasvanud inimese kehas", "Mis on 206?"],
            [
                "Eestis sündinud loodusteadlane, keda peetakse embrüoloogia rajajaks",
                "Kes on Karl Ernst von Baer?",
            ],
        ]),
        category("sport", "Sport", 0, [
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

        category("maailm", "Maailm", 1, [
            ["Maailma suurim ookean", "Mis on Vaikne ookean?"],
            ["Austraalia pealinn", "Mis on Canberra?"],
            ["Riik, kus asub Machu Picchu", "Mis on Peruu?"],
            ["Maailma väikseim riik pindala poolest", "Mis on Vatikan?"],
            ["Riik, mille pealinn on Ulaanbaatar", "Mis on Mongoolia?"],
        ]),
        category("muusika", "Muusika", 1, [
            ["Nii palju keeli on tavalisel kitarril", "Mis on kuus?"],
            ['Ooperi "Võluflööt" helilooja', "Kes on Wolfgang Amadeus Mozart?"],
            ['Bänd, kes esitas loo "Bohemian Rhapsody"', "Mis on Queen?"],
            [
                "Eesti dirigent, kes oli aastaid Detroidi sümfooniaorkestri peadirigent",
                "Kes on Neeme Järvi?",
            ],
            [
                "Helilooja, kes kirjutas üheksa sümfooniat ja jäi elu lõpuks kurdiks",
                "Kes on Ludwig van Beethoven?",
            ],
        ]),
        category("film", "Film ja teater", 1, [
            [
                "Ameerika filmiauhind, mida jagab filmiakadeemia",
                "Mis on Oscar?",
            ],
            [
                "Filmifestival, mida peetakse Prantsusmaal Côte d'Azuril",
                "Mis on Cannes'i filmifestival?",
            ],
            [
                "Shakespeare'i tragöödia, mis algab kolme nõia kohtumisega",
                "Mis on Macbeth?",
            ],
            [
                'Režissöör, kes lavastas 1969. aasta filmi "Viimne reliikvia"',
                "Kes on Grigori Kromanov?",
            ],
            [
                'Eesti animarežissöör, kes lavastas joonisfilmi "Suur Tõll"',
                "Kes on Rein Raamat?",
            ],
        ]),
        category("loodus", "Elusloodus", 1, [
            ["Suurim maismaaloom", "Mis on aafrika elevant?"],
            ["Kiireim maismaaloom", "Mis on gepard?"],
            ["Neid loetakse, et määrata puu vanust", "Mis on aastarõngad?"],
            ["Ainus imetaja, kes suudab tõeliselt lennata", "Mis on nahkhiir?"],
            ["Loom, kellel on kolm südant", "Mis on kaheksajalg?"],
        ]),
        category("keeled", "Sõnad ja keeled", 1, [
            ["Nii palju tähti on eesti tähestikus", "Mis on 32?"],
            ["Keel, mida räägitakse Brasiilias", "Mis on portugali keel?"],
            ["Keelkond, kuhu kuulub eesti keel", "Mis on uurali keelkond?"],
            ["Nii palju käändeid on eesti keeles", "Mis on 14?"],
            [
                'Ladinakeelne väljend, mis tähendab "ma mõtlen, järelikult ma olen"',
                "Mis on cogito, ergo sum?",
            ],
        ]),
    ],
};
