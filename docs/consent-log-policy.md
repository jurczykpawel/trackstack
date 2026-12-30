# Consent log for site owners

With CookieStack 0.6.0, the log belongs to you in your Cloudflare account or on your server. If an installer needs access to visitor data, sign a data processing agreement before granting access and revoke access when the work ends.

## Adapt your privacy policy

Check the wording against your site before publishing. Replace the brackets with your contact email and the following details.

- In your brand file, use the group's `cookie.name` and your chosen `cookie.days` (defaults are `cc_cookie` and 182 days). Keep the sentence about a local copy only if you set `cookie.storageKey`.
- In `instance.json`, choose `consentLog.days`. The default and minimum are the longest cookie period across all groups.
- Check `hosting` in the same file. Use Cloudflare for D1 or name your server provider and check its backup period. [D1 backups](https://developers.cloudflare.com/d1/reference/time-travel/) cover 7 days on Workers Free and 30 on Workers Paid.

### English

> The [cookie name] cookie remembers your choice for [cookie days] days. A local copy can restore it during that time. If you decline from the start, your choice stays in your browser.
>
> We record consent, changes and withdrawals to show what you agreed to. Each entry contains random numbers for the choice and entry, the domain, settings group, notice version, accepted purposes, decision type and time of receipt. It contains no IP address, full page URL or device details.
>
> [Provider] hosts our database. Entries are due for deletion [log days] days after receipt. Low traffic or failures can delay deletion. Backups may retain entries for up to [backup days] more days.
>
> You can withdraw consent in cookie settings at any time. To see, correct or delete your entries, email [email] with the choice number shown there.

### Polski

> Plik cookie [nazwa] pamięta Twój wybór przez [liczba dni] dni. W tym czasie kopia w pamięci przeglądarki może przywrócić wybór. Jeśli od razu odmówisz, Twój wybór zostaje tylko w przeglądarce.
>
> Zapisujemy zgodę, jej zmiany i wycofanie, żeby móc wykazać, czego dotyczyła zgoda. Wpis zawiera losowe numery wyboru i wpisu, domenę, grupę ustawień, wersję komunikatu, zaakceptowane cele, rodzaj decyzji i czas jej otrzymania. Nie zawiera adresu IP, pełnego adresu strony ani danych o urządzeniu.
>
> Naszą bazę prowadzi [dostawca]. Wpisy usuwamy po [liczba dni w dzienniku] dniach od otrzymania. Mały ruch lub awaria mogą opóźnić usunięcie. W kopiach zapasowych wpisy mogą pozostać jeszcze przez maksymalnie [liczba dni w kopiach] dni.
>
> Zgodę możesz w każdej chwili wycofać w ustawieniach zgód. Jeśli chcesz zobaczyć, poprawić lub usunąć wpisy, napisz na [adres e-mail] i podaj widoczny tam numer wyboru.

## Handle a request

1. Ask for **Your choice number** from cookie settings in the same browser. Check who is asking. An entry shows that the site received a choice. It cannot prove who made it.
2. For deletion, ask the visitor to withdraw consent, close all tabs for your site and clear its site data. An open tab can still send a pending entry. Continue handling the request even if the visitor cannot do this.
3. Read the entries for that number. For deletion, erase them and read again to check that none remain.
4. Reply promptly and within [one month of the request](https://eur-lex.europa.eu/eli/reg/2016/679/oj/eng#art_12). Give the result and, for deletion, when the last backup containing the entries expires.

**Cloudflare D1.** Have your operator use [operations.ts](../operations.ts) with the instance directory, Cloudflare connection with D1 Edit access and the choice number. Read with `decisionsOf(dir, targets, consentId)` and delete with `eraseDecisions(dir, targets, consentId)`.

**Your own server.** In the [Docker Compose directory](client-setup.md#4a-path-c-your-own-server-with-docker), replace `<consentId>` with the whole choice number. Run the first command to read. Run the second only for deletion.

```sh
docker compose exec consent node server.mjs decisions '<consentId>'
docker compose exec consent node server.mjs erase '<consentId>'
```

**Reading the result.** A first refusal leaves no entry. An outage can also leave a gap. If the first visit involved several tabs, the number in settings may have no entries. The log puts `first` first and sorts the rest by receipt time. A delayed `again` or `change` can appear after a later choice.

**Tip.** Keep deleted choice numbers outside the database only until the affected backups expire so you can repeat deletions after a restore before using the data.
