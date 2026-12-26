"""Configuration thématique de la plateforme (eau & nutrition, focus Maroc).

Tout le référentiel thématique est ici : pour ajouter un thème (énergie, santé...)
il suffit d'ajouter une entrée dans THEMES.
"""

COUNTRY = "MA"
MIN_YEAR = 2016          # on cartographie l'activité récente (10 dernières années)
MAX_WORKS_PER_THEME = 800  # plafond de publications récupérées par thème (POC)

THEMES = {
    "eau": {
        "label": "Eau",
        # Requête booléenne OpenAlex (titre + résumé)
        "query": '(water OR irrigation OR groundwater OR wastewater OR desalination '
                 'OR aquifer OR drought OR hydrology OR "water quality")',
        "subthemes": {
            "Ressources souterraines & hydrologie": ["water table", "nappe phréatique", 
                "groundwater", "aquifer", "hydrolog", "watershed", "catchment", "nappe",
                "recharge", "isotop", "spring water", "hydrogeolog", "river", "basin", "dam", "souterrain", "bassin", "barrage", "oued", "hydrolog"],
            "Irrigation & agriculture": ["hydroponi", "pompage", "pumping water", "rétention de l'eau", "water retention", 
                "irrigat", "drip", "crop water", "evapotranspiration", "water use efficiency",
                "deficit", "water productivity", "soil moisture", "agricultur", "goutte", "agricole", "culture", "verger", "agrume"],
            "Dessalement & membranes": ["fresh water", "production d'eau douce", "humidification", "distillat", "eau salée", "salt water", "condensation", 
                "desalinat", "reverse osmosis", "membrane", "brackish", "seawater", "nanofiltration", "dessal", "osmose", "eau de mer", "saumâtre"],
            "Eaux usées & réutilisation": ["waste water", "eaux usees", "eau usee", "sewer", "égout", "recycling water", "water recycling", "recyclage d'eau", "recyclage des eaux", "chasse wc", "lavage", 
                "wastewater", "sewage", "effluent", "reuse", "sludge", "treated water",
                "constructed wetland", "olive mill", "leachate", "anaerobic digest", "eaux usées", "épuration", "réutilisation", "boues", "margine", "assainissement"],
            "Qualité & dépollution": ["treatment of water", "treating water", "traitement des eaux", "filtration", "colorant", "floculation", "flocculation", "charbon actif", "activated carbon", "water treatment", "corrosion", 
                "pollut", "heavy metal", "contamina", "adsorption", "removal", "dye", "nitrate",
                "water quality", "photocataly", "pesticide", "fluoride", "potable", "drinking", "qualité de l'eau", "dépollu", "métaux lourds", "contamin"],
            "Climat, sécheresse & gouvernance": ["water saving", "économi", "economi", "mitigeur", "water meter", "compteur", "consommation d'eau", "evaporation", "rainwater", "pluvia", "récupération", "water level", 
                "drought", "climate", "rainfall", "precipitation", "scarcity", "governance",
                "management", "remote sensing", "flood", "policy", "satellite", "sécheresse", "climat", "pluie", "pénurie", "gouvernance", "gestion", "télédétection", "inondation"],
        },
    },
    "nutrition": {
        "label": "Nutrition",
        "query": '(nutrition OR nutritional OR malnutrition OR "food security" OR micronutrient '
                 'OR stunting OR obesity OR "dietary intake" OR "food fortification" '
                 'OR "functional food" OR "food safety" OR "nutritional value")',
        "subthemes": {
            "Malnutrition & santé publique": ["glycémi", "glycemi", "allerg", "gliadin", 
                "malnutrition", "stunting", "anemia", "anaemia", "obesity", "overweight",
                "maternal", "vitamin", "micronutrient", "iodine", "diabet", "wasting",
                "children", "infant", "deficien", "anémie", "obésité", "retard de croissance", "carence", "enfant", "santé publique"],
            "Sécurité alimentaire & systèmes": [
                "food security", "food insecurity", "food system", "supply chain", "price",
                "import", "self-sufficiency", "resilien", "value chain", "sécurité alimentaire", "insécurité alimentaire", "chaîne de valeur", "approvisionnement", "souveraineté"],
            "Produits locaux & aliments fonctionnels": [
                "argan", "olive", "date palm", "dates", "cactus", "opuntia", "honey", "saffron",
                "carob", "camel", "quinoa", "phenolic", "antioxidant", "bioactive", "legume",
                "medicinal plant", "essential oil", "dattes", "figue", "miel", "safran", "caroube", "chameau", "chamelle", "légumineuse", "plantes médicinales", "huile essentielle", "terroir"],
            "Technologie & sécurité sanitaire des aliments": ["bread", "pain ", "farine", "flour", "couscous", "dairy", "lait", "milk", "oil quality", "beverage", "boisson", "collagen", "gélatine", "gelatin", "krill", "food-grade", "supplement", "complément", "denrées", "foodstuff", "aliments", 
                "food processing", "fortif", "shelf life", "mycotoxin", "aflatoxin",
                "food safety", "packaging", "fermentat", "probiotic", "lactic", "microbial",
                "contamination", "preservation", "transformation", "enrichi", "conservation", "emballage", "mycotoxine", "fermenté", "probiotique", "sécurité sanitaire"],
            # Pertinent pour le Maroc (OCP, UM6P, MAScIR) : sécurité alimentaire par la production
            "Fertilisation & nutrition des cultures": [
                "fertili", "engrais", "biostimul", "soil amendment", "amendement", "compost",
                "bioinocul", "nitrogen fixation", "fixation biologique", "npk", "phosphate fertil",
                "slow-release", "libération lente", "urea", "urée"],
            "Régimes & comportements alimentaires": [
                "diet", "mediterranean", "consumption", "eating", "breastfeeding",
                "food intake", "habits", "adolescent", "students", "régime", "alimentation", "habitudes", "consommation", "allaitement"],
        },
    },
}

# Mots ignorés quand on analyse la description d'un défi (onglet « Constituer une équipe »)
STOPWORDS = """le la les de des du un une et en au aux pour par sur dans avec sans the of and
for in on to a an with est sont qui que quoi dont ou où plus moins nos notre leur leurs ce cette
ces ses son sa je nous vous ils elles il elle on être avoir faire comment améliorer développer
réduire maroc marocain marocaine morocco moroccan""".split()

# Type d'institution OpenAlex -> secteur de la plateforme
SECTOR_OF_TYPE = {
    "education": "Université & école",
    "company": "Entreprise",
    "government": "Recherche publique & État",
    "facility": "Recherche publique & État",
    "archive": "Recherche publique & État",
    "healthcare": "Santé",
    "nonprofit": "ONG & associations",
    "funder": "ONG & associations",
    "other": "Autre",
}
SECTORS = ["Université & école", "Entreprise", "Recherche publique & État", "Santé",
           "ONG & associations", "Autre"]

# Géocodage minimal (projets, brevets et auto-déclarations sans coordonnées)
CITIES = {
    "rabat": (34.0209, -6.8416), "casablanca": (33.5731, -7.5898), "marrakech": (31.6295, -7.9811),
    "fès": (34.0181, -5.0078), "fes": (34.0181, -5.0078), "agadir": (30.4278, -9.5981),
    "meknès": (33.8935, -5.5473), "meknes": (33.8935, -5.5473), "oujda": (34.6814, -1.9086),
    "tanger": (35.7595, -5.8340), "kénitra": (34.2610, -6.5802), "kenitra": (34.2610, -6.5802),
    "el jadida": (33.2316, -8.5007), "benguerir": (32.2359, -7.9540), "ben guerir": (32.2359, -7.9540),
    "settat": (33.0010, -7.6166), "tétouan": (35.5785, -5.3684), "tetouan": (35.5785, -5.3684),
    "errachidia": (31.9314, -4.4244), "laâyoune": (27.1253, -13.1625), "laayoune": (27.1253, -13.1625),
    "dakhla": (23.6848, -15.9580), "béni mellal": (32.3373, -6.3498), "beni mellal": (32.3373, -6.3498),
    "ouarzazate": (30.9189, -6.8934), "safi": (32.2994, -9.2372), "khouribga": (32.8811, -6.9063),
    "nador": (35.1681, -2.9335), "taza": (34.2100, -4.0100), "essaouira": (31.5085, -9.7595),
    "paris": (48.8566, 2.3522), "montréal": (45.5019, -73.5674), "montreal": (45.5019, -73.5674),
    "bruxelles": (50.8503, 4.3517), "madrid": (40.4168, -3.7038), "londres": (51.5072, -0.1276),
    "berlin": (52.52, 13.405), "new york": (40.7128, -74.006), "dubaï": (25.2048, 55.2708),
    "lyon": (45.764, 4.8357), "toulouse": (43.6047, 1.4442), "barcelone": (41.3874, 2.1686),
    "amsterdam": (52.3676, 4.9041), "genève": (46.2044, 6.1432), "doha": (25.2854, 51.531),
}
