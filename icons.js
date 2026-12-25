// Workflow Manager – Copyright © 2026 Kevin Lutter. MIT-Lizenz, siehe LICENSE.
/**
 * Lokales, minimales Icon-Modul als Ersatz für das Lucide-CDN-Skript
 * (https://unpkg.com/lucide@latest), damit die App komplett offline läuft.
 *
 * API-kompatibel zum bisherigen Code: `lucide.createIcons()` durchsucht das
 * DOM nach Elementen mit `data-lucide="name"` und ersetzt sie durch ein
 * passendes Inline-SVG - genau wie das echte Lucide-Skript.
 *
 * Ein Teil der Icon-Pfade stammt direkt aus der offiziellen Lucide-Bibliothek
 * (ISC-Lizenz, Lizenztext siehe THIRD-PARTY-NOTICES.txt), ein anderer Teil sind eigene, im gleichen visuellen Stil
 * (24x24 Raster, stroke="currentColor", stroke-width 2, runde Linienenden)
 * gehaltene Ersatz-Icons für Namen, die hier nicht einzeln nachgeladen wurden.
 */
(function () {
    const DEFAULT_ATTRS = {
        xmlns: "http://www.w3.org/2000/svg",
        width: "24",
        height: "24",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round"
    };

    // Jedes Icon: Liste von [tagName, { attribut: wert, ... }]
    const ICONS = {
        "pencil": [
            ["path", { d: "M21.17 6.81a1 1 0 0 0-3.99-3.98L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.63l4.35-1.32a2 2 0 0 0 .83-.5z" }],
            ["path", { d: "m15 5 4 4" }]
        ],

        "rotate-ccw": [
            ["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
            ["path", { d: "M3 3v5h5" }]
        ],

        "plus": [["path", { d: "M12 5v14" }], ["path", { d: "M5 12h14" }]],

        "archive": [
            ["rect", { x: "3", y: "4", width: "18", height: "4", rx: "1" }],
            ["path", { d: "M5 8v11a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8" }],
            ["path", { d: "M10 12h4" }]
        ],

        "x": [["path", { d: "M18 6 6 18" }], ["path", { d: "m6 6 12 12" }]],

        "info": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "M12 16v-4" }],
            ["path", { d: "M12 8h.01" }]
        ],

        "search": [
            ["circle", { cx: "11", cy: "11", r: "8" }],
            ["path", { d: "m21 21-4.3-4.3" }]
        ],

        "folder-search": [
            ["path", { d: "M10.7 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v3" }],
            ["circle", { cx: "17.5", cy: "17.5", r: "2.5" }],
            ["path", { d: "M19.3 19.3 21 21" }]
        ],

        "eye": [
            ["path", { d: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z" }],
            ["circle", { cx: "12", cy: "12", r: "3" }]
        ],

        "external-link": [
            ["path", { d: "M15 3h6v6" }],
            ["path", { d: "M10 14 21 3" }],
            ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }]
        ],

        "loader-2": [
            ["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]
        ],

        "user-plus": [
            ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
            ["circle", { cx: "9", cy: "7", r: "4" }],
            ["line", { x1: "19", x2: "19", y1: "8", y2: "14" }],
            ["line", { x1: "22", x2: "16", y1: "11", y2: "11" }]
        ],

        "share-2": [
            ["circle", { cx: "18", cy: "5", r: "3" }],
            ["circle", { cx: "6", cy: "12", r: "3" }],
            ["circle", { cx: "18", cy: "19", r: "3" }],
            ["line", { x1: "8.59", x2: "15.42", y1: "13.51", y2: "17.49" }],
            ["line", { x1: "15.41", x2: "8.59", y1: "6.51", y2: "10.49" }]
        ],

        "smile": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "M8 14s1.5 2 4 2 4-2 4-2" }],
            ["line", { x1: "9", x2: "9.01", y1: "9", y2: "9" }],
            ["line", { x1: "15", x2: "15.01", y1: "9", y2: "9" }]
        ],

        "message-circle": [
            ["path", { d: "M7.9 20A9 9 0 1 0 4 16.1L2 22Z" }]
        ],

        "refresh-cw": [
            ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
            ["path", { d: "M21 3v5h-5" }],
            ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
            ["path", { d: "M8 16H3v5" }]
        ],

        "send": [
            ["path", { d: "M14.536 21.686a.5.5 0 0 0 .937-.024l6.5-19.5a.496.496 0 0 0-.635-.635l-19.5 6.5a.5.5 0 0 0-.024.937l7.93 3.18a2 2 0 0 1 1.112 1.11z" }],
            ["path", { d: "m21.854 2.147-10.94 10.939" }]
        ],

        "file-down": [
            ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" }],
            ["path", { d: "M14 2v6h6" }],
            ["path", { d: "M12 18v-6" }],
            ["path", { d: "m9 15 3 3 3-3" }]
        ],

        "printer": [
            ["path", { d: "M6 9V2h12v7" }],
            ["path", { d: "M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2" }],
            ["rect", { x: "6", y: "14", width: "12", height: "8" }]
        ],

        "paperclip": [
            ["path", { d: "m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" }]
        ],

        "image": [
            ["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }],
            ["circle", { cx: "9", cy: "9", r: "2" }],
            ["path", { d: "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" }]
        ],

        "chevron-up": [["path", { d: "m18 15-6-6-6 6" }]],

        "log-out": [["path", { d: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" }], ["path", { d: "m16 17 5-5-5-5" }], ["path", { d: "M21 12H9" }]],

        "chevron-down": [["path", { d: "m6 9 6 6 6-6" }]],
        "chevron-left": [["path", { d: "m15 18-6-6 6-6" }]],
        "chevron-right": [["path", { d: "m9 18 6-6-6-6" }]],
        "alert-circle": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "M12 8v4" }],
            ["path", { d: "M12 16h.01" }]
        ],
        "x-circle": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "m15 9-6 6" }],
            ["path", { d: "m9 9 6 6" }]
        ],
        "circle": [["circle", { cx: "12", cy: "12", r: "10" }]],
        "user": [
            ["path", { d: "M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2" }],
            ["circle", { cx: "12", cy: "7", r: "4" }]
        ],
        "user-check": [
            ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
            ["circle", { cx: "9", cy: "7", r: "4" }],
            ["path", { d: "m16 11 2 2 4-4" }]
        ],
        "users": [
            ["path", { d: "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" }],
            ["circle", { cx: "9", cy: "7", r: "4" }],
            ["path", { d: "M22 21v-2a4 4 0 0 0-3-3.87" }],
            ["path", { d: "M16 3.13a4 4 0 0 1 0 7.75" }]
        ],
        "copy": [
            ["rect", { x: "8", y: "8", width: "14", height: "14", rx: "2", ry: "2" }],
            ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }]
        ],

        "search": [["circle", { cx: "11", cy: "11", r: "8" }], ["path", { d: "m21 21-4.3-4.3" }]],

        "lock": [
            ["rect", { x: "3", y: "11", width: "18", height: "11", rx: "2" }],
            ["path", { d: "M7 11V7a5 5 0 0 1 10 0v4" }]
        ],

        "key": [
            ["circle", { cx: "8", cy: "15", r: "4" }],
            ["path", { d: "m10.5 12.5 8-8" }],
            ["path", { d: "m16 6 2 2" }],
            ["path", { d: "m13.5 8.5 2 2" }]
        ],

        "database": [
            ["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }],
            ["path", { d: "M3 5v14a9 3 0 0 0 18 0V5" }],
            ["path", { d: "M3 12a9 3 0 0 0 18 0" }]
        ],

        "file-text": [
            ["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z" }],
            ["path", { d: "M14 2v6h6" }],
            ["path", { d: "M16 13H8" }],
            ["path", { d: "M16 17H8" }],
            ["path", { d: "M10 9H8" }]
        ],

        "flag": [
            ["path", { d: "M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" }],
            ["path", { d: "M4 22V15" }]
        ],

        "folder-open": [
            ["path", { d: "m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2" }]
        ],

        "download": [
            ["path", { d: "M12 15V3" }],
            ["path", { d: "M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" }],
            ["path", { d: "m7 10 5 5 5-5" }]
        ],

        "folder-plus": [
            ["path", { d: "M4 20a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2Z" }],
            ["path", { d: "M12 10v6" }],
            ["path", { d: "M9 13h6" }]
        ],

        "history": [
            ["path", { d: "M3 12a9 9 0 1 0 3-6.7L3 8" }],
            ["path", { d: "M3 3v5h5" }],
            ["path", { d: "M12 7v5l4 2" }]
        ],

        "list-checks": [
            ["path", { d: "m3 7 2 2 3-3" }],
            ["path", { d: "m3 15 2 2 3-3" }],
            ["path", { d: "M11 6h9" }],
            ["path", { d: "M11 12h9" }],
            ["path", { d: "M11 18h9" }]
        ],

        "mouse-pointer-click": [
            ["path", { d: "M3 3l7 18 2-7 7-2z" }],
            ["path", { d: "m13 13 6 6" }]
        ],

        "save": [
            ["path", { d: "M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2Z" }],
            ["path", { d: "M17 21v-8H7v8" }],
            ["path", { d: "M7 3v5h8" }]
        ],

        "scan-line": [
            ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
            ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
            ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
            ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
            ["path", { d: "M3 12h18" }]
        ],

        "grip-vertical": [
            ["circle", { cx: "9", cy: "12", r: "1" }],
            ["circle", { cx: "9", cy: "5", r: "1" }],
            ["circle", { cx: "9", cy: "19", r: "1" }],
            ["circle", { cx: "15", cy: "12", r: "1" }],
            ["circle", { cx: "15", cy: "5", r: "1" }],
            ["circle", { cx: "15", cy: "19", r: "1" }]
        ],

        "moon": [
            ["path", { d: "M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z" }]
        ],

        "sun": [
            ["circle", { cx: "12", cy: "12", r: "4" }],
            ["path", { d: "M12 2v2" }],
            ["path", { d: "M12 20v2" }],
            ["path", { d: "m4.93 4.93 1.41 1.41" }],
            ["path", { d: "m17.66 17.66 1.41 1.41" }],
            ["path", { d: "M2 12h2" }],
            ["path", { d: "M20 12h2" }],
            ["path", { d: "m6.34 17.66-1.41 1.41" }],
            ["path", { d: "m19.07 4.93-1.41 1.41" }]
        ],

        "shield": [["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" }]],

        "shield-check": [
            ["path", { d: "M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z" }],
            ["path", { d: "m9 12 2 2 4-4" }]
        ],

        "tags": [
            ["path", { d: "M9 5H2v7l9.29 9.29a1 1 0 0 0 1.41 0l6.29-6.29a1 1 0 0 0 0-1.41z" }],
            ["path", { d: "M6 9.01V9" }]
        ],

        "trash-2": [
            ["path", { d: "M3 6h18" }],
            ["path", { d: "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" }],
            ["path", { d: "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" }],
            ["path", { d: "M10 11v6" }],
            ["path", { d: "M14 11v6" }]
        ],

        "upload-cloud": [
            ["path", { d: "M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" }],
            ["path", { d: "M12 12v9" }],
            ["path", { d: "m16 16-4-4-4 4" }]
        ],

        "download-cloud": [
            ["path", { d: "M4 14.899A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.5 8.242" }],
            ["path", { d: "M12 12v9" }],
            ["path", { d: "m8 17 4 4 4-4" }]
        ],

        "alert-triangle": [
            ["path", { d: "m21.73 18-8-14a2 2 0 0 0-3.46 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z" }],
            ["path", { d: "M12 9v4" }],
            ["path", { d: "M12 17h.01" }]
        ],

        // Original Lucide-Pfaddaten (ISC-Lizenz):
        "barcode": [
            ["path", { d: "M3 5v14" }], ["path", { d: "M8 5v14" }], ["path", { d: "M12 5v14" }],
            ["path", { d: "M17 5v14" }], ["path", { d: "M21 5v14" }]
        ],
        "check": [["path", { d: "M20 6 9 17l-5-5" }]],
        "arrow-left": [["path", { d: "m12 19-7-7 7-7" }], ["path", { d: "M19 12H5" }]],
        "clock": [["circle", { cx: "12", cy: "12", r: "10" }], ["path", { d: "M12 6v6l4 2" }]],
        "help-circle": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
            ["path", { d: "M12 17h.01" }]
        ],
        "check-circle": [
            ["circle", { cx: "12", cy: "12", r: "10" }],
            ["path", { d: "m9 12 2 2 4-4" }]
        ],
        "check-circle-2": [
            ["path", { d: "M21.801 10A10 10 0 1 1 17 3.335" }],
            ["path", { d: "m9 11 3 3L22 4" }]
        ],

        "list": [
            ["circle", { cx: "4", cy: "6", r: "1" }],
            ["path", { d: "M9 6h11" }],
            ["circle", { cx: "4", cy: "12", r: "1" }],
            ["path", { d: "M9 12h11" }],
            ["circle", { cx: "4", cy: "18", r: "1" }],
            ["path", { d: "M9 18h11" }]
        ],

        "settings": [
            ["path", { d: "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915" }],
            ["circle", { cx: "12", cy: "12", r: "3" }]
        ],

        "columns-3": [
            ["rect", { x: "3", y: "3", width: "5", height: "18", rx: "1" }],
            ["rect", { x: "9.5", y: "3", width: "5", height: "18", rx: "1" }],
            ["rect", { x: "16", y: "3", width: "5", height: "18", rx: "1" }]
        ]
    };

    function createIcons() {
        document.querySelectorAll("[data-lucide]").forEach((el) => {
            const name = el.getAttribute("data-lucide");
            const nodes = ICONS[name];
            if (!nodes) {
                console.warn(`[icons.js] Icon "${name}" nicht gefunden.`);
                return;
            }

            const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
            Object.entries(DEFAULT_ATTRS).forEach(([k, v]) => svg.setAttribute(k, v));

            const existingClass = el.getAttribute("class") || "";
            svg.setAttribute("class", `lucide lucide-${name} ${existingClass}`.trim());

            // Falls das Original-Element eine ID (oder title-Attribut für Tooltips)
            // hatte, muss die auf das neue SVG übertragen werden - sonst schlagen
            // spätere document.getElementById(...)-Zugriffe fehl.
            const existingId = el.getAttribute("id");
            if (existingId) svg.setAttribute("id", existingId);
            const existingTitle = el.getAttribute("title");
            if (existingTitle) svg.setAttribute("title", existingTitle);

            nodes.forEach(([tag, attrs]) => {
                const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
                Object.entries(attrs).forEach(([k, v]) => node.setAttribute(k, String(v)));
                svg.appendChild(node);
            });

            el.replaceWith(svg);
        });
    }

    window.lucide = { createIcons };
})();
