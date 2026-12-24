"use strict";

/**
 * Extra catalog brands with a Get details pipeline.
 * Official site is tried first when siteOrigin is set; retailers fill misses.
 * They never set isPublished.
 *
 * Ferrari, Logues, and Roberto Cavalli stay out of this catalog.
 */

const { createRetailerBrand } = require("../lib/createRetailerBrand");

const LOCAL_BRAND_DEFS = [
  {
    id: "dw",
    label: "DW",
    searchName: "Daniel Wellington",
    siteOrigin: "https://www.danielwellington.com",
    aliases: ["dw", "daniel wellington"],
  },
  {
    id: "just-cavalli",
    label: "Just Cavalli",
    searchName: "Just Cavalli",
    siteOrigin: "https://www.robertocavalli.com",
    aliases: ["just cavalli", "just-cavalli"],
  },
  {
    id: "giordano",
    label: "Giordano",
    searchName: "Giordano",
    siteOrigin: "https://www.giordano.com",
    aliases: ["giordano"],
  },
  {
    id: "romanson",
    label: "Romanson",
    searchName: "Romanson",
    siteOrigin: "https://www.romanson.com",
    aliases: ["romanson"],
  },
  {
    id: "gc",
    label: "GC",
    searchName: "Gc Guess Collection",
    siteOrigin: "https://www.gcwatches.com",
    aliases: ["gc", "guess collection"],
  },
  {
    id: "boss",
    label: "Boss",
    searchName: "Hugo Boss",
    siteOrigin: "https://www.hugoboss.com",
    aliases: ["boss", "hugo boss"],
  },
  {
    id: "calvin-klein",
    label: "Calvin Klein",
    searchName: "Calvin Klein",
    siteOrigin: "https://www.calvinklein.us",
    aliases: ["calvin klein", "calvin-klein", "ck"],
  },
  {
    id: "swarovski",
    label: "Swarovski",
    searchName: "Swarovski",
    siteOrigin: "https://www.swarovski.com",
    aliases: ["swarovski"],
  },
  {
    id: "britime",
    label: "Britime",
    searchName: "Britime",
    siteOrigin: "",
    aliases: ["britime"],
  },
  {
    id: "bering",
    label: "Bering",
    searchName: "Bering",
    siteOrigin: "https://www.beringtime.com",
    aliases: ["bering"],
  },
  {
    id: "diesel",
    label: "Diesel",
    searchName: "Diesel",
    siteOrigin: "https://www.diesel.com",
    aliases: ["diesel"],
  },
  {
    id: "cerruti",
    label: "Cerruti",
    searchName: "Cerruti 1881",
    siteOrigin: "https://www.cerruti.com",
    aliases: ["cerruti", "cerruti 1881"],
  },
  {
    id: "aston-martin",
    label: "Aston Martin",
    searchName: "Aston Martin",
    siteOrigin: "",
    aliases: ["aston martin", "aston-martin"],
  },
  {
    id: "tommy-hilfiger",
    label: "Tommy Hilfiger",
    searchName: "Tommy Hilfiger",
    siteOrigin: "https://usa.tommy.com",
    aliases: ["tommy hilfiger", "tommy-hilfiger"],
  },
  {
    id: "movado",
    label: "Movado",
    searchName: "Movado",
    siteOrigin: "https://www.movado.com",
    aliases: ["movado"],
  },
  {
    id: "versus",
    label: "Versus",
    searchName: "Versus Versace",
    siteOrigin: "https://www.versace.com",
    aliases: ["versus", "versus versace"],
  },
  {
    id: "skagen",
    label: "Skagen",
    searchName: "Skagen",
    siteOrigin: "https://www.skagen.com",
    aliases: ["skagen"],
  },
  {
    id: "obaku",
    label: "Obaku",
    searchName: "Obaku",
    siteOrigin: "https://www.obaku.com",
    aliases: ["obaku"],
  },
];

const LOCAL_ENRICHMENT_BRANDS = LOCAL_BRAND_DEFS.map((def) => ({
  ...def,
  brandRe: new RegExp(
    `^(${def.aliases.map((a) => a.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})$`,
    "i"
  ),
  mod: createRetailerBrand({
    brand: def.label,
    id: def.id,
    siteOrigin: def.siteOrigin || "",
    preset: "extra_local",
  }),
}));

const byId = new Map(LOCAL_ENRICHMENT_BRANDS.map((brand) => [brand.id, brand]));

function findLocalBrand(brandName) {
  const raw = String(brandName || "").trim().toLowerCase();
  if (!raw) return null;
  return (
    LOCAL_ENRICHMENT_BRANDS.find(
      (brand) => brand.label.toLowerCase() === raw || brand.aliases.includes(raw)
    ) || null
  );
}

function getBrandModule(id) {
  const brand = byId.get(id);
  if (!brand) throw new Error(`Unknown local enrichment brand: ${id}`);
  return brand.mod;
}

module.exports = {
  LOCAL_BRAND_DEFS,
  LOCAL_ENRICHMENT_BRANDS,
  findLocalBrand,
  getBrandModule,
};
