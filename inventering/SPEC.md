# X-Vapes Inventering – specifikation

**Mål:** Inventeringslista för X-Vapes AB (559457-7537) på surfplatta. Artiklarna ärvs från vapespecialisten.se.
**Används av:** den som räknar i lager och butik, den som bestyrker och redovisningen vid bokslut.
**Klart när:** appen går att installera på Android-platta (APK) och på iPad (webbapp), alla rätta artiklar finns med, varje funktion är provkörd och PDF/Excel går att lämna till revisorn.

## Urval från butiken
- Ingår ej: kategorierna Outlet, Mix Pack och Start Paket med underkategorier. Står inom parentes högst upp i app, PDF och Excel.
- Samlingsprodukter ersätts av sina varianter, eftersom varje variant har eget art.nr.
- Dolda samlingsprodukter är dubbletter av egna artiklar och räknas inte, utom fem familjer som saknar egen artikel.
- Synkningen skriver aldrig över inmatade värden och avbryts utan ändring om butiken inte lämnar alla produkter.

## Data
`catalog` (från butiken) · `articles` (inköpspris, EAN st, EAN paket, st/paket, manuellt med/utan) · `inventories` (bokslutsdatum, bilaga, upprättat av, bestyrks av, upprättat datum, låst ögonblicksbild) · `counts` (antal i lager och butik per inventering). Pengar i hela ören. Allt sparas på plattan vid varje tangenttryck.

## Funktioner
Tabell med inmatning · sök och filter · EAN-skanning med kamera eller handskanner · koppla okänd EAN · pris på helt urval · import från Excel/CSV · egna artiklar · lås inventering · PDF, Excel, säkerhetskopia · synk med butiken · frivillig WooCommerce-nyckel för inköpspris, EAN och saldo.

## Inte nu
Orderhantering och delad databas mellan flera plattor.

## Risker
Dubbelräkning (dolda varianter, dubbelskanning) · ofullständig synk · räknad vara utan inköpspris ger för låg summa · EAN skannad i ett antalsfält · förlorad data om appen avinstalleras.

## Bedömning (skriven före bygget)
Funktion 0,30 · Robusthet och säkerhet 0,20 · Hantverk 0,20 · Design 0,20 · Originalitet 0,10. Godkänt: minst 7,5 viktat och inga kritiska fel.
