/** Meta's Special Ad Category rules: what a housing, employment, financial or political campaign may target. */
export const metaSpecialCategories = { housing: "HOUSING", employment: "EMPLOYMENT", financial_services: "FINANCIAL_PRODUCTS_SERVICES", politics: "ISSUES_ELECTIONS_POLITICS" } as const;
export type SpecialCategory = keyof typeof metaSpecialCategories;

const unionCountries = "AT BE BG HR CY CZ DK EE FI FR DE GR HU IE IT LV LT LU MT NL PL PT RO SK SI ES SE GF GP MQ RE YT MF".split(" ");
const europeanCountries = [...unionCountries, ..."AD AL AX BA BY CH FO GB GG GI IM IS JE LI MC MD ME MK NO RS RU SM UA VA XK".split(" ")];

export interface AudienceFacts { ages?: { min: number; max: number }; gender: boolean; interests: boolean; postal: boolean; radiusKm?: number; countries: readonly string[] }

/** Why this audience cannot be used, in words that say what to change. O(countries). */
export function categoryRefusal(required: { category: SpecialCategory; facts: AudienceFacts }): string | undefined {
  return required.category === "politics" ? politicsRefusal(required.facts) : restrictedRefusal(required.facts);
}
/** Meta stopped political ads in the European Union in October 2025. */
function politicsRefusal({ countries }: AudienceFacts): string | undefined {
  return countries.some(country => unionCountries.includes(country)) ? "Meta does not allow political ads in the European Union. Remove the EU countries." : undefined;
}
/** Housing, employment and financial ads must reach everyone in a broad area. */
function restrictedRefusal(facts: AudienceFacts): string | undefined {
  const lead = "Meta limits targeting for housing, job and financial ads. ";
  const rules: [boolean, string][] = [
    [facts.ages !== undefined && (facts.ages.min !== 18 || facts.ages.max !== 65), "Remove the age range: these ads must reach ages 18 to 65+."],
    [facts.gender, "Remove the gender: these ads must reach all genders."],
    [facts.interests, "Remove the interests."],
    [facts.postal, "Remove the postal codes and use whole countries or a radius."],
  ];
  const broken = rules.find(([applies]) => applies);
  if (broken) return lead + broken[1];
  const minimum = minimumRadiusKm(facts);
  return facts.radiusKm !== undefined && facts.radiusKm < minimum ? `${lead}Make the radius at least ${minimum} km.` : undefined;
}
function minimumRadiusKm({ countries }: AudienceFacts): number {
  if (countries.some(country => country === "US" || country === "CA")) return 25;
  return countries.some(country => europeanCountries.includes(country)) ? 15 : 0;
}

interface PlanFacts {
  campaign: { specialAdCategories: readonly string[]; specialAdCategoryCountry?: readonly string[] };
  adset: { targeting: { age_min: number; age_max: number; countries?: readonly string[]; genders?: unknown; flexible_spec?: unknown; zips?: readonly { key: string }[]; custom_locations?: readonly { radius: number }[] } };
  ad?: object; ads?: readonly object[];
}
export function isPolitical({ campaign }: Pick<PlanFacts, "campaign">): boolean {
  return campaign.specialAdCategories.includes(metaSpecialCategories.politics);
}
/** The rules are read off the declared countries, so those must be the targeted ones. A radius names no country. */
function targetsDeclared({ targeting, declared }: { targeting: PlanFacts["adset"]["targeting"]; declared: readonly string[] }): boolean {
  const { countries, zips } = targeting;
  if (countries) return countries.length === declared.length && countries.every(country => declared.includes(country));
  return zips?.every(zip => declared.includes(zip.key.split(":")[0])) ?? true;
}
/** The same rules on a deployment plan, however it was written: no category is created without them. O(ads). */
export function specialPlanAllowed(plan: PlanFacts): boolean {
  const { specialAdCategories, specialAdCategoryCountry } = plan.campaign;
  if (specialAdCategories.length === 0) return specialAdCategoryCountry === undefined;
  if (!specialAdCategoryCountry) return false;
  // A political label cannot be added to a creative that already exists.
  if (isPolitical(plan) && !(plan.ads ?? [plan.ad!]).every(ad => "assetId" in ad)) return false;
  const { targeting } = plan.adset;
  if (!targetsDeclared({ targeting, declared: specialAdCategoryCountry })) return false;
  return categoryRefusal({ category: isPolitical(plan) ? "politics" : "housing", facts: { ages: { min: targeting.age_min, max: targeting.age_max },
    gender: targeting.genders !== undefined, interests: targeting.flexible_spec !== undefined, postal: targeting.zips !== undefined,
    radiusKm: targeting.custom_locations?.[0]?.radius, countries: specialAdCategoryCountry } }) === undefined;
}
