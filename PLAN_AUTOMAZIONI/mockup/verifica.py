"""Prova il mockup via Chromium locale. Passare --anteprime per rigenerare le PNG."""

import argparse
import os
import tempfile
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

root = Path(__file__).resolve().parent
screens = root.parent / "anteprime"
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--anteprime", action="store_true")
args = parser.parse_args()
tmp_base = Path.home() / ".cache/agent-tmp/CrmForMe"
tmp_base.mkdir(parents=True, exist_ok=True)
if args.anteprime:
    screens.mkdir(exist_ok=True)


def capture(page, name):
    if args.anteprime:
        page.screenshot(path=screens / (name + ".png"), animations="disabled")


def desktop(browser):
    context = browser.new_context(
        viewport={"width": 1440, "height": 900}, locale="it-IT"
    )
    page = context.new_page()
    errors = []
    network = []
    page.on("pageerror", lambda err: errors.append(str(err)))
    page.on(
        "console", lambda log: errors.append(log.text) if log.type == "error" else None
    )
    page.on(
        "request",
        lambda req: (
            network.append(req.url) if req.url.startswith(("http:", "https:")) else None
        ),
    )
    page.goto((root / "index.html").as_uri())
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="priorita Testo Alta")).to_be_visible()
    capture(page, "editor-desktop")

    page.get_by_role("button", name="Modifica dati").click()
    page.get_by_role("spinbutton", name="importo").fill("100")
    page.get_by_role("button", name="Salva dati").click()
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="priorita Testo Normale")).to_be_visible()
    page.get_by_role("button", name="Apri Decisione").click()
    page.get_by_role("button", name="Prova Decisione").click()
    expect(page.locator("#branch-result")).to_have_text("Ramo selezionato · Altrimenti")
    page.get_by_label("Booleano · è uguale a").fill("false")
    page.get_by_role("button", name="Prova Decisione").click()
    expect(page.locator("#branch-result")).to_have_text("Ramo selezionato · Priorità")
    capture(page, "decisione")
    page.get_by_role("button", name="Torna al codice").click()

    page.get_by_role("button", name="Input (2)").click()
    page.get_by_role("button", name="Aggiungi input").click()
    page.get_by_label("Nome input 3").fill("totalePrecedente")
    page.get_by_label("Sorgente input 3").select_option("previous")
    expect(page.locator(".specimen")).to_contain_text("125")
    page.get_by_role("button", name="Rimuovi input 3").click()
    expect(page.get_by_role("button", name="Input (2)")).to_be_visible()
    page.get_by_role("button", name="Output (3)").click()
    page.get_by_role("checkbox", name="Facoltativo").first.check()
    expect(page.get_by_role("checkbox", name="Facoltativo").first).to_be_checked()
    page.get_by_role("button", name="Codice", exact=True).click()
    page.get_by_role("button", name="Espandi editor").click()
    expect(page.locator("#nav")).to_be_hidden()
    page.get_by_role("button", name="Riduci editor").click()

    page.get_by_label("Esempio", exact=True).select_option("rome")
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="ora Numero 3")).to_be_visible()
    page.get_by_role("button", name="Modifica dati").click()
    page.get_by_label("Istante UTC").select_option("2026-03-29T00:59:00Z")
    page.get_by_role("button", name="Salva dati").click()
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="ora Numero 1")).to_be_visible()
    expect(page.get_by_role("row", name="minuti Numero 59")).to_be_visible()
    page.get_by_label("Codice JavaScript").fill("return { provaPersonalizzata: 3 }")
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("Hai modificato lo script")
    page.get_by_role("button", name="Ripristina esempio").click()

    page.get_by_label("Esempio", exact=True).select_option("http")
    page.get_by_role("button", name="Modifica dati").click()
    page.get_by_label("Risposta HTTP di esempio").select_option("503")
    page.get_by_role("button", name="Salva dati").click()
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("HTTP 503 simulato")
    page.get_by_role("button", name="Modifica dati").click()
    page.get_by_label("Risposta HTTP di esempio").select_option("200")
    page.get_by_role("button", name="Salva dati").click()
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="motivi Lista")).to_contain_text(
        '["Indirizzo valido"]'
    )
    page.get_by_role("button", name="Richieste HTTP", exact=True).click()
    expect(page.get_by_label("Esito della prova")).to_contain_text("HTTP 200")

    page.get_by_role("button", name="Destinazioni HTTP", exact=True).click()
    expect(page.get_by_text("Sola lettura", exact=True)).to_be_visible()
    expect(page.get_by_role("button", name="Aggiungi destinazione")).to_have_count(0)
    page.get_by_label("Ruolo di prova").select_option("admin")
    page.get_by_role("button", name="Aggiungi destinazione").click()
    page.get_by_role("button", name="Salva destinazione").click()
    expect(page.locator(".section-list")).to_contain_text("Gestionale demo")
    page.get_by_role("button", name="Revoca").first.click()
    page.get_by_role("dialog").get_by_role("button", name="Revoca").click()
    expect(page.get_by_text("Revocata", exact=True)).to_be_visible()
    capture(page, "destinazioni-admin")
    page.locator("#nav [data-screen=script]").click()
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("alert")).to_contain_text("Destinazione revocata")
    page.get_by_label("Esempio", exact=True).select_option("decimal")
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="totale Testo 600.00")).to_be_visible()
    page.get_by_role("button", name="Librerie JavaScript", exact=True).click()
    page.get_by_role("button", name="Installa libreria").click()
    page.get_by_role("button", name="Installa", exact=True).click()
    expect(page.get_by_text("libphonenumber-js", exact=True)).to_be_visible()
    page.locator("#nav [data-screen=script]").click()
    page.get_by_label("Ruolo di prova").select_option("marketing")
    page.get_by_role("button", name="Pubblica", exact=True).click()
    page.get_by_role("button", name="Pubblica versione").click()
    expect(page.locator("#draft-badge")).to_have_text("Versione 1")
    page.get_by_role("button", name="Attiva tema scuro").click()
    expect(page.get_by_role("button", name="Attiva tema chiaro")).to_be_visible()
    capture(page, "editor-scuro")
    assert not errors, errors
    assert not network, network
    context.close()


def mobile(browser):
    context = browser.new_context(
        viewport={"width": 375, "height": 812},
        is_mobile=True,
        has_touch=True,
        locale="it-IT",
    )
    page = context.new_page()
    page.goto((root / "index.html").as_uri())
    page.get_by_role("button", name="Prova codice", exact=True).click()
    expect(page.get_by_role("row", name="priorita Testo Alta")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    page.evaluate("window.scrollTo(0,0)")
    capture(page, "editor-mobile")
    page.get_by_label("Vista", exact=True).select_option("decision")
    page.get_by_role("button", name="Prova Decisione").click()
    expect(page.locator("#branch-result")).to_have_text("Ramo selezionato · Priorità")
    page.get_by_label("Vista", exact=True).select_option("targets")
    page.get_by_label("Ruolo di prova").select_option("admin")
    page.get_by_role("button", name="Aggiungi destinazione").click()
    expect(page.get_by_role("dialog")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    capture(page, "destinazione-mobile")
    page.get_by_role("button", name="Annulla").click()
    expect(page.get_by_role("dialog")).to_be_hidden()
    context.close()


with tempfile.TemporaryDirectory(prefix="js-mockup-check-", dir=tmp_base) as temp:
    os.environ["TMPDIR"] = temp
    with sync_playwright() as playwright:
        with playwright.chromium.launch() as browser:
            desktop(browser)
            mobile(browser)
print("OK · Chromium 1440x900 e 375x812 · flussi verificati · zero richieste HTTP")
