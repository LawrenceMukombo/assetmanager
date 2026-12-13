import { eq, and } from "drizzle-orm";
import { db, provinces, districts } from "@workspace/db";

export interface CountryDistrictSeed {
  code: string;
  name: string;
}

export interface CountryProvinceSeed {
  code: string;
  name: string;
  region: string;
  capitalCity?: string;
  districts: CountryDistrictSeed[];
}

export interface CountryLocationPreset {
  countryCode: string;
  countryName: string;
  provinces: CountryProvinceSeed[];
}

export const COUNTRY_LOCATION_PRESETS: Record<string, CountryLocationPreset> = {
  ZMB: {
    countryCode: "ZMB",
    countryName: "Zambia",
    provinces: [
      {
        code: "ZMB-LSK", name: "Lusaka Province", region: "Central-South", capitalCity: "Lusaka",
        districts: [
          { code: "ZMB-LSK-LSK", name: "Lusaka District" },
          { code: "ZMB-LSK-KAF", name: "Kafue District" },
          { code: "ZMB-LSK-CHG", name: "Chongwe District" },
          { code: "ZMB-LSK-CHL", name: "Chilanga District" },
          { code: "ZMB-LSK-LUA", name: "Luangwa District" },
          { code: "ZMB-LSK-RUF", name: "Rufunsa District" },
        ],
      },
      {
        code: "ZMB-CB", name: "Copperbelt Province", region: "Northern-Central", capitalCity: "Ndola",
        districts: [
          { code: "ZMB-CB-NDO", name: "Ndola District" },
          { code: "ZMB-CB-KIT", name: "Kitwe District" },
          { code: "ZMB-CB-CHG", name: "Chingola District" },
          { code: "ZMB-CB-MUF", name: "Mufulira District" },
          { code: "ZMB-CB-LUA", name: "Luanshya District" },
          { code: "ZMB-CB-KAL", name: "Kalulushi District" },
          { code: "ZMB-CB-CHB", name: "Chililabombwe District" },
          { code: "ZMB-CB-MAS", name: "Masaiti District" },
          { code: "ZMB-CB-MPO", name: "Mpongwe District" },
          { code: "ZMB-CB-LUF", name: "Lufwanyama District" },
        ],
      },
      {
        code: "ZMB-CEN", name: "Central Province", region: "Central", capitalCity: "Kabwe",
        districts: [
          { code: "ZMB-CEN-KAB", name: "Kabwe District" },
          { code: "ZMB-CEN-KAP", name: "Kapiri Mposhi District" },
          { code: "ZMB-CEN-MKU", name: "Mkushi District" },
          { code: "ZMB-CEN-MUM", name: "Mumbwa District" },
          { code: "ZMB-CEN-SER", name: "Serenje District" },
          { code: "ZMB-CEN-CHB", name: "Chibombo District" },
          { code: "ZMB-CEN-CHS", name: "Chisamba District" },
        ],
      },
      {
        code: "ZMB-SOU", name: "Southern Province", region: "Southern", capitalCity: "Choma",
        districts: [
          { code: "ZMB-SOU-CHO", name: "Choma District" },
          { code: "ZMB-SOU-LIV", name: "Livingstone District" },
          { code: "ZMB-SOU-MAZ", name: "Mazabuka District" },
          { code: "ZMB-SOU-MON", name: "Monze District" },
          { code: "ZMB-SOU-KAL", name: "Kalomo District" },
          { code: "ZMB-SOU-NAM", name: "Namwala District" },
          { code: "ZMB-SOU-SIA", name: "Siavonga District" },
        ],
      },
      {
        code: "ZMB-EAS", name: "Eastern Province", region: "Eastern", capitalCity: "Chipata",
        districts: [
          { code: "ZMB-EAS-CHP", name: "Chipata District" },
          { code: "ZMB-EAS-PET", name: "Petauke District" },
          { code: "ZMB-EAS-KAT", name: "Katete District" },
          { code: "ZMB-EAS-LUN", name: "Lundazi District" },
          { code: "ZMB-EAS-NYI", name: "Nyimba District" },
          { code: "ZMB-EAS-MAM", name: "Mambwe District" },
        ],
      },
      {
        code: "ZMB-NOR", name: "Northern Province", region: "Northern", capitalCity: "Kasama",
        districts: [
          { code: "ZMB-NOR-KAS", name: "Kasama District" },
          { code: "ZMB-NOR-MBA", name: "Mbala District" },
          { code: "ZMB-NOR-MPU", name: "Mpulungu District" },
          { code: "ZMB-NOR-MUN", name: "Mungwi District" },
          { code: "ZMB-NOR-LUW", name: "Luwingu District" },
        ],
      },
      {
        code: "ZMB-MUC", name: "Muchinga Province", region: "North-Eastern", capitalCity: "Chinsali",
        districts: [
          { code: "ZMB-MUC-CHN", name: "Chinsali District" },
          { code: "ZMB-MUC-MPI", name: "Mpika District" },
          { code: "ZMB-MUC-NAK", name: "Nakonde District" },
          { code: "ZMB-MUC-ISO", name: "Isoka District" },
        ],
      },
      {
        code: "ZMB-LUA", name: "Luapula Province", region: "Northern", capitalCity: "Mansa",
        districts: [
          { code: "ZMB-LUA-MAN", name: "Mansa District" },
          { code: "ZMB-LUA-SAM", name: "Samfya District" },
          { code: "ZMB-LUA-KAW", name: "Kawambwa District" },
          { code: "ZMB-LUA-NCH", name: "Nchelenge District" },
        ],
      },
      {
        code: "ZMB-NW", name: "North-Western Province", region: "North-Western", capitalCity: "Solwezi",
        districts: [
          { code: "ZMB-NW-SOL", name: "Solwezi District" },
          { code: "ZMB-NW-KAL", name: "Kalumbila District" },
          { code: "ZMB-NW-MUF", name: "Mufumbwe District" },
          { code: "ZMB-NW-KAS", name: "Kasempa District" },
          { code: "ZMB-NW-MWI", name: "Mwinilunga District" },
          { code: "ZMB-NW-ZAM", name: "Zambezi District" },
        ],
      },
      {
        code: "ZMB-WES", name: "Western Province", region: "Western", capitalCity: "Mongu",
        districts: [
          { code: "ZMB-WES-MON", name: "Mongu District" },
          { code: "ZMB-WES-SEN", name: "Senanga District" },
          { code: "ZMB-WES-KAO", name: "Kaoma District" },
          { code: "ZMB-WES-SES", name: "Sesheke District" },
          { code: "ZMB-WES-KAL", name: "Kalabo District" },
        ],
      },
    ],
  },

  KEN: {
    countryCode: "KEN",
    countryName: "Kenya",
    provinces: [
      {
        code: "KEN-NBO", name: "Nairobi County", region: "Nairobi", capitalCity: "Nairobi",
        districts: [
          { code: "KEN-NBO-WST", name: "Westlands Sub-County" },
          { code: "KEN-NBO-LAN", name: "Lang'ata Sub-County" },
          { code: "KEN-NBO-EMB", name: "Embakasi Sub-County" },
          { code: "KEN-NBO-KAS", name: "Kasarani Sub-County" },
        ],
      },
      {
        code: "KEN-MBA", name: "Mombasa County", region: "Coast", capitalCity: "Mombasa",
        districts: [
          { code: "KEN-MBA-MVI", name: "Mvita Sub-County" },
          { code: "KEN-MBA-NYA", name: "Nyali Sub-County" },
          { code: "KEN-MBA-LIK", name: "Likoni Sub-County" },
          { code: "KEN-MBA-CHA", name: "Changamwe Sub-County" },
        ],
      },
      {
        code: "KEN-KSM", name: "Kisumu County", region: "Nyanza", capitalCity: "Kisumu",
        districts: [
          { code: "KEN-KSM-CEN", name: "Kisumu Central Sub-County" },
          { code: "KEN-KSM-EAS", name: "Kisumu East Sub-County" },
          { code: "KEN-KSM-WES", name: "Kisumu West Sub-County" },
          { code: "KEN-KSM-NYA", name: "Nyando Sub-County" },
        ],
      },
      {
        code: "KEN-NKR", name: "Nakuru County", region: "Rift Valley", capitalCity: "Nakuru",
        districts: [
          { code: "KEN-NKR-EAS", name: "Nakuru Town East Sub-County" },
          { code: "KEN-NKR-WES", name: "Nakuru Town West Sub-County" },
          { code: "KEN-NKR-NAI", name: "Naivasha Sub-County" },
          { code: "KEN-NKR-GIL", name: "Gilgil Sub-County" },
        ],
      },
      {
        code: "KEN-UGS", name: "Uasin Gishu County", region: "Rift Valley", capitalCity: "Eldoret",
        districts: [
          { code: "KEN-UGS-AIN", name: "Ainabkoi Sub-County" },
          { code: "KEN-UGS-KAP", name: "Kapseret Sub-County" },
          { code: "KEN-UGS-SOY", name: "Soy Sub-County" },
          { code: "KEN-UGS-TUR", name: "Turbo Sub-County" },
        ],
      },
      {
        code: "KEN-KBU", name: "Kiambu County", region: "Central", capitalCity: "Kiambu",
        districts: [
          { code: "KEN-KBU-THK", name: "Thika Town Sub-County" },
          { code: "KEN-KBU-RUI", name: "Ruiru Sub-County" },
          { code: "KEN-KBU-KIK", name: "Kikuyu Sub-County" },
          { code: "KEN-KBU-LIM", name: "Limuru Sub-County" },
        ],
      },
      {
        code: "KEN-MCH", name: "Machakos County", region: "Eastern", capitalCity: "Machakos",
        districts: [
          { code: "KEN-MCH-TWN", name: "Machakos Town Sub-County" },
          { code: "KEN-MCH-MAV", name: "Mavoko Sub-County" },
          { code: "KEN-MCH-KAN", name: "Kangundo Sub-County" },
        ],
      },
      {
        code: "KEN-GAR", name: "Garissa County", region: "North Eastern", capitalCity: "Garissa",
        districts: [
          { code: "KEN-GAR-TWN", name: "Garissa Township Sub-County" },
          { code: "KEN-GAR-DAD", name: "Dadaab Sub-County" },
          { code: "KEN-GAR-IJA", name: "Ijara Sub-County" },
        ],
      },
    ],
  },

  RWA: {
    countryCode: "RWA",
    countryName: "Rwanda",
    provinces: [
      {
        code: "RWA-KGL", name: "Kigali City", region: "Central", capitalCity: "Kigali",
        districts: [
          { code: "RWA-KGL-GAS", name: "Gasabo District" },
          { code: "RWA-KGL-KIC", name: "Kicukiro District" },
          { code: "RWA-KGL-NYA", name: "Nyarugenge District" },
        ],
      },
      {
        code: "RWA-EAS", name: "Eastern Province", region: "East", capitalCity: "Rwamagana",
        districts: [
          { code: "RWA-EAS-BUG", name: "Bugesera District" },
          { code: "RWA-EAS-GAT", name: "Gatsibo District" },
          { code: "RWA-EAS-KAY", name: "Kayonza District" },
          { code: "RWA-EAS-KIR", name: "Kirehe District" },
          { code: "RWA-EAS-NGO", name: "Ngoma District" },
          { code: "RWA-EAS-NYA", name: "Nyagatare District" },
          { code: "RWA-EAS-RWA", name: "Rwamagana District" },
        ],
      },
      {
        code: "RWA-NOR", name: "Northern Province", region: "North", capitalCity: "Musanze",
        districts: [
          { code: "RWA-NOR-BUR", name: "Burera District" },
          { code: "RWA-NOR-GAK", name: "Gakenke District" },
          { code: "RWA-NOR-GIC", name: "Gicumbi District" },
          { code: "RWA-NOR-MUS", name: "Musanze District" },
          { code: "RWA-NOR-RUL", name: "Rulindo District" },
        ],
      },
      {
        code: "RWA-SOU", name: "Southern Province", region: "South", capitalCity: "Nyanza",
        districts: [
          { code: "RWA-SOU-GIS", name: "Gisagara District" },
          { code: "RWA-SOU-HUY", name: "Huye District" },
          { code: "RWA-SOU-KAM", name: "Kamonyi District" },
          { code: "RWA-SOU-MUH", name: "Muhanga District" },
          { code: "RWA-SOU-NYG", name: "Nyamagabe District" },
          { code: "RWA-SOU-NYZ", name: "Nyanza District" },
          { code: "RWA-SOU-NYR", name: "Nyaruguru District" },
          { code: "RWA-SOU-RUH", name: "Ruhango District" },
        ],
      },
      {
        code: "RWA-WES", name: "Western Province", region: "West", capitalCity: "Karongi",
        districts: [
          { code: "RWA-WES-KAR", name: "Karongi District" },
          { code: "RWA-WES-NGO", name: "Ngororero District" },
          { code: "RWA-WES-NYB", name: "Nyabihu District" },
          { code: "RWA-WES-NYM", name: "Nyamasheke District" },
          { code: "RWA-WES-RUB", name: "Rubavu District" },
          { code: "RWA-WES-RUS", name: "Rusizi District" },
          { code: "RWA-WES-RUT", name: "Rutsiro District" },
        ],
      },
    ],
  },

  GHA: {
    countryCode: "GHA",
    countryName: "Ghana",
    provinces: [
      {
        code: "GHA-GAR", name: "Greater Accra Region", region: "Southern", capitalCity: "Accra",
        districts: [
          { code: "GHA-GAR-AMA", name: "Accra Metropolitan" },
          { code: "GHA-GAR-TMA", name: "Tema Metropolitan" },
          { code: "GHA-GAR-GAE", name: "Ga East Municipal" },
          { code: "GHA-GAR-GAW", name: "Ga West Municipal" },
        ],
      },
      {
        code: "GHA-ASH", name: "Ashanti Region", region: "Middle Belt", capitalCity: "Kumasi",
        districts: [
          { code: "GHA-ASH-KMA", name: "Kumasi Metropolitan" },
          { code: "GHA-ASH-OBU", name: "Obuasi Municipal" },
          { code: "GHA-ASH-EJI", name: "Ejisu Municipal" },
          { code: "GHA-ASH-MPO", name: "Mampong Municipal" },
        ],
      },
      {
        code: "GHA-WES", name: "Western Region", region: "Southern", capitalCity: "Sekondi-Takoradi",
        districts: [
          { code: "GHA-WES-STM", name: "Sekondi-Takoradi Metropolitan" },
          { code: "GHA-WES-TAR", name: "Tarkwa-Nsuaem Municipal" },
          { code: "GHA-WES-AHA", name: "Ahanta West Municipal" },
        ],
      },
      {
        code: "GHA-CEN", name: "Central Region", region: "Southern", capitalCity: "Cape Coast",
        districts: [
          { code: "GHA-CEN-CCM", name: "Cape Coast Metropolitan" },
          { code: "GHA-CEN-KAS", name: "Awutu Senya East (Kasoa)" },
          { code: "GHA-CEN-WIN", name: "Effutu Municipal (Winneba)" },
        ],
      },
      {
        code: "GHA-EAS", name: "Eastern Region", region: "Southern", capitalCity: "Koforidua",
        districts: [
          { code: "GHA-EAS-NJS", name: "New Juaben South Municipal" },
          { code: "GHA-EAS-NSAW", name: "Nsawam Adoagyiri Municipal" },
          { code: "GHA-EAS-SUH", name: "Suhum Municipal" },
        ],
      },
      {
        code: "GHA-NOR", name: "Northern Region", region: "Northern", capitalCity: "Tamale",
        districts: [
          { code: "GHA-NOR-TAM", name: "Tamale Metropolitan" },
          { code: "GHA-NOR-YEN", name: "Yendi Municipal" },
          { code: "GHA-NOR-SAV", name: "Savelugu Municipal" },
        ],
      },
      {
        code: "GHA-VOL", name: "Volta Region", region: "Eastern", capitalCity: "Ho",
        districts: [
          { code: "GHA-VOL-HOM", name: "Ho Municipal" },
          { code: "GHA-VOL-HOH", name: "Hohoe Municipal" },
          { code: "GHA-VOL-KET", name: "Keta Municipal" },
        ],
      },
    ],
  },

  PNG: {
    countryCode: "PNG",
    countryName: "Papua New Guinea",
    provinces: [
      {
        code: "PNG-NCD", name: "National Capital District", region: "Southern", capitalCity: "Port Moresby",
        districts: [
          { code: "PNG-NCD-NE", name: "Moresby North-East District" },
          { code: "PNG-NCD-NW", name: "Moresby North-West District" },
          { code: "PNG-NCD-SO", name: "Moresby South District" },
        ],
      },
      {
        code: "PNG-CP", name: "Central Province", region: "Southern", capitalCity: "Port Moresby",
        districts: [
          { code: "PNG-CP-AB", name: "Abau District" },
          { code: "PNG-CP-GO", name: "Goilala District" },
          { code: "PNG-CP-HI", name: "Hiri District" },
          { code: "PNG-CP-KA", name: "Kairuku District" },
          { code: "PNG-CP-RI", name: "Rigo District" },
        ],
      },
      {
        code: "PNG-MO", name: "Morobe Province", region: "Momase", capitalCity: "Lae",
        districts: [
          { code: "PNG-MO-LAE", name: "Lae District" },
          { code: "PNG-MO-HG", name: "Huon Gulf District" },
          { code: "PNG-MO-BU", name: "Bulolo District" },
          { code: "PNG-MO-FI", name: "Finschhafen District" },
          { code: "PNG-MO-MK", name: "Markham District" },
        ],
      },
      {
        code: "PNG-EH", name: "Eastern Highlands Province", region: "Highlands", capitalCity: "Goroka",
        districts: [
          { code: "PNG-EH-GO", name: "Goroka District" },
          { code: "PNG-EH-KA", name: "Kainantu District" },
          { code: "PNG-EH-DA", name: "Daulo District" },
        ],
      },
      {
        code: "PNG-WHP", name: "Western Highlands Province", region: "Highlands", capitalCity: "Mt Hagen",
        districts: [
          { code: "PNG-WHP-MH", name: "Mt Hagen District" },
          { code: "PNG-WHP-DE", name: "Dei District" },
          { code: "PNG-WHP-MB", name: "Mul-Baiyer District" },
        ],
      },
      {
        code: "PNG-ENB", name: "East New Britain Province", region: "Islands", capitalCity: "Kokopo",
        districts: [
          { code: "PNG-ENB-KO", name: "Kokopo District" },
          { code: "PNG-ENB-RA", name: "Rabaul District" },
          { code: "PNG-ENB-GA", name: "Gazelle District" },
          { code: "PNG-ENB-PO", name: "Pomio District" },
        ],
      },
      {
        code: "PNG-MD", name: "Madang Province", region: "Momase", capitalCity: "Madang",
        districts: [
          { code: "PNG-MD-MA", name: "Madang District" },
          { code: "PNG-MD-BO", name: "Bogia District" },
          { code: "PNG-MD-SU", name: "Sumkar District" },
        ],
      },
      {
        code: "PNG-SA", name: "Sandaun (West Sepik) Province", region: "Momase", capitalCity: "Vanimo",
        districts: [
          { code: "PNG-SA-VG", name: "Vanimo-Green River District" },
          { code: "PNG-SA-AL", name: "Aitape-Lumi District" },
          { code: "PNG-SA-TE", name: "Telefomin District" },
        ],
      },
    ],
  },

  ZAF: {
    countryCode: "ZAF",
    countryName: "South Africa",
    provinces: [
      {
        code: "ZAF-GP", name: "Gauteng", region: "Northern", capitalCity: "Johannesburg",
        districts: [
          { code: "ZAF-GP-JHB", name: "City of Johannesburg" },
          { code: "ZAF-GP-TSH", name: "City of Tshwane (Pretoria)" },
          { code: "ZAF-GP-EKU", name: "City of Ekurhuleni" },
        ],
      },
      {
        code: "ZAF-WC", name: "Western Cape", region: "Southern", capitalCity: "Cape Town",
        districts: [
          { code: "ZAF-WC-CPT", name: "City of Cape Town" },
          { code: "ZAF-WC-CWL", name: "Cape Winelands District" },
          { code: "ZAF-WC-GRD", name: "Garden Route District" },
        ],
      },
      {
        code: "ZAF-KZN", name: "KwaZulu-Natal", region: "Eastern", capitalCity: "Pietermaritzburg",
        districts: [
          { code: "ZAF-KZN-ETH", name: "eThekwini Metropolitan (Durban)" },
          { code: "ZAF-KZN-UMG", name: "uMgungundlovu District" },
          { code: "ZAF-KZN-KCT", name: "King Cetshwayo District" },
        ],
      },
      {
        code: "ZAF-EC", name: "Eastern Cape", region: "Southern", capitalCity: "Bhisho",
        districts: [
          { code: "ZAF-EC-NMB", name: "Nelson Mandela Bay" },
          { code: "ZAF-EC-BCM", name: "Buffalo City" },
        ],
      },
      {
        code: "ZAF-LP", name: "Limpopo", region: "Northern", capitalCity: "Polokwane",
        districts: [
          { code: "ZAF-LP-CAP", name: "Capricorn District" },
          { code: "ZAF-LP-VHM", name: "Vhembe District" },
        ],
      },
    ],
  },

  AUS: {
    countryCode: "AUS",
    countryName: "Australia",
    provinces: [
      {
        code: "AUS-NSW", name: "New South Wales", region: "Eastern", capitalCity: "Sydney",
        districts: [
          { code: "AUS-NSW-SYD", name: "Greater Sydney" },
          { code: "AUS-NSW-HUN", name: "Hunter / Newcastle" },
          { code: "AUS-NSW-ILL", name: "Illawarra / Wollongong" },
        ],
      },
      {
        code: "AUS-QLD", name: "Queensland", region: "Eastern", capitalCity: "Brisbane",
        districts: [
          { code: "AUS-QLD-BNE", name: "Greater Brisbane" },
          { code: "AUS-QLD-CNS", name: "Far North Queensland (Cairns)" },
          { code: "AUS-QLD-TSV", name: "North Queensland (Townsville)" },
        ],
      },
      {
        code: "AUS-VIC", name: "Victoria", region: "Southern", capitalCity: "Melbourne",
        districts: [
          { code: "AUS-VIC-MEL", name: "Greater Melbourne" },
          { code: "AUS-VIC-GEE", name: "Barwon / Geelong" },
        ],
      },
      {
        code: "AUS-WA", name: "Western Australia", region: "Western", capitalCity: "Perth",
        districts: [
          { code: "AUS-WA-PER", name: "Greater Perth" },
          { code: "AUS-WA-PIL", name: "Pilbara Region" },
        ],
      },
      {
        code: "AUS-ACT", name: "Australian Capital Territory", region: "Eastern", capitalCity: "Canberra",
        districts: [
          { code: "AUS-ACT-CBR", name: "Canberra District" },
        ],
      },
    ],
  },
};

export function getCountryLocationPreset(countryCode?: string | null): CountryLocationPreset | null {
  if (!countryCode) return null;
  const key = countryCode.trim().toUpperCase();
  return COUNTRY_LOCATION_PRESETS[key] ?? null;
}

export function listAvailableCountryPresets() {
  return Object.values(COUNTRY_LOCATION_PRESETS).map((c) => ({
    countryCode: c.countryCode,
    countryName: c.countryName,
    provinceCount: c.provinces.length,
    districtCount: c.provinces.reduce((sum, p) => sum + p.districts.length, 0),
  }));
}

/**
 * Idempotently populates regions, provinces, and districts for a specific
 * country tenant. Strictly scoped to `tenantId` — never modifies or deletes
 * existing records or records belonging to other countries/tenants.
 */
export async function seedCountryLocationsForTenant(
  tenantId: string,
  countryCode: string,
): Promise<{ provincesCreated: number; districtsCreated: number; presetFound: boolean }> {
  const preset = getCountryLocationPreset(countryCode);
  if (!preset) {
    return { provincesCreated: 0, districtsCreated: 0, presetFound: false };
  }

  let provincesCreated = 0;
  let districtsCreated = 0;

  // Load existing provinces for THIS tenant only to avoid duplicating by name
  const existingTenantProvs = await db
    .select()
    .from(provinces)
    .where(eq(provinces.tenantId, tenantId));

  const provByName = new Map(existingTenantProvs.map((p) => [p.provinceName.trim().toLowerCase(), p]));
  const provByCode = new Map(existingTenantProvs.map((p) => [p.provinceCode.trim().toUpperCase(), p]));

  for (const pSeed of preset.provinces) {
    let prov = provByName.get(pSeed.name.trim().toLowerCase()) || provByCode.get(pSeed.code.toUpperCase());

    if (!prov) {
      // Ensure code uniqueness even if another tenant used the same code
      const [codeClash] = await db
        .select({ id: provinces.id })
        .from(provinces)
        .where(eq(provinces.provinceCode, pSeed.code))
        .limit(1);

      const finalCode = codeClash
        ? `${pSeed.code}-${tenantId.slice(0, 4).toUpperCase()}`
        : pSeed.code;

      const [inserted] = await db
        .insert(provinces)
        .values({
          tenantId,
          provinceName: pSeed.name,
          provinceCode: finalCode,
          region: pSeed.region,
          capitalCity: pSeed.capitalCity ?? null,
          active: true,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted) {
        prov = inserted;
        provincesCreated++;
        provByName.set(pSeed.name.trim().toLowerCase(), inserted);
        provByCode.set(finalCode.toUpperCase(), inserted);
      }
    }

    if (!prov) continue;

    const existingDists = await db
      .select()
      .from(districts)
      .where(eq(districts.provinceId, prov.id));
    const distByName = new Map(existingDists.map((d) => [d.districtName.trim().toLowerCase(), d]));

    for (const dSeed of pSeed.districts) {
      if (distByName.has(dSeed.name.trim().toLowerCase())) continue;

      const [distCodeClash] = await db
        .select({ id: districts.id })
        .from(districts)
        .where(eq(districts.districtCode, dSeed.code))
        .limit(1);

      const finalDistCode = distCodeClash
        ? `${dSeed.code}-${tenantId.slice(0, 4).toUpperCase()}`
        : dSeed.code;

      const [insertedDist] = await db
        .insert(districts)
        .values({
          provinceId: prov.id,
          districtName: dSeed.name,
          districtCode: finalDistCode,
          active: true,
        })
        .onConflictDoNothing()
        .returning();

      if (insertedDist) {
        districtsCreated++;
        distByName.set(dSeed.name.trim().toLowerCase(), insertedDist);
      }
    }
  }

  // Keep `and` import used cleanly if needed
  void and;
  return { provincesCreated, districtsCreated, presetFound: true };
}
