"""Smoke dei percorsi CRM con risposte API locali. Avviare Vite e passare il relativo URL."""

import sys
from pathlib import Path
from urllib.parse import urlparse
from playwright.sync_api import sync_playwright, expect

URL = sys.argv[1].rstrip("/")
screens = Path(sys.argv[2]) if len(sys.argv) > 2 else None
browser_errors = []
requests = []
permissions = [
    "contacts:read",
    "automations:read",
    "automations:write",
    "automations:publish",
    "settings:manage",
]
settings = dict(
    enabled=True,
    enforce_http=True,
    daily_limit=100,
    available=True,
    builder_available=True,
    generation=1,
)
catalog = dict(settings=settings, destinations=[], libraries=[])
step = dict(
    id="script",
    type="javascript",
    inputs={"amount": {"type": "event", "field": "amountMinor", "fallback": 12}},
    code="return { total: inputData.amount * 2 };",
    outputs=[dict(path=["total"], type="number")],
)
graph = dict(
    schema_version=1,
    nodes=[
        dict(
            id="goal",
            type="goal",
            position=dict(x=0, y=0),
            triggers=[dict(type="contact_created")],
        ),
        dict(
            id="seq",
            type="sequence",
            label="Ordini",
            position=dict(x=350, y=0),
            steps=[step],
        ),
        dict(
            id="decision",
            type="decision",
            position=dict(x=700, y=0),
            branches=[
                dict(id="high", filter=dict(type="group", op="and", conditions=[]))
            ],
        ),
    ],
    edges=[
        dict(id="e1", source="goal", target="seq"),
        dict(id="e2", source="seq", target="decision"),
    ],
)
detail = dict(
    id="fixture",
    name="Ordini",
    status="draft",
    settings={},
    description=None,
    folder_id=None,
    has_unpublished_changes=True,
    active_enrollments=0,
    draft_revision=1,
    draft_graph=graph,
    published_version=None,
    created_at="2026-01-01T00:00:00Z",
    updated_at="2026-01-01T00:00:00Z",
)


def api(route):
    req = route.request
    path = urlparse(req.url).path
    body = req.post_data_json if req.post_data else None
    requests.append((req.method, path, body))
    data = {"data": [], "next_cursor": None}
    if path == "/api/me":
        data = dict(
            user=dict(
                id="tester",
                name="Operatore",
                email="op@example.test",
                locale="it",
                theme="light",
            ),
            memberships=[
                dict(slug="demo", name="Demo", role="owner", permissions=permissions)
            ],
            lastTenantSlug="demo",
            canCreateTenant=False,
        )
    elif path.endswith("/me"):
        data = dict(
            permissions=permissions,
            role="owner",
            tenant=dict(id="demo", slug="demo", name="Demo"),
        )
    elif path.endswith("/assist/status"):
        data = {"sessions": [], "supportSession": False}
    elif path == "/api/me/update":
        data = {"update": None}
    elif path.endswith("/catalog"):
        data = catalog
    elif path.endswith("/automations/fixture"):
        data = detail
    elif path.endswith("/automations/fixture/validate"):
        data = {
            "issues": [],
            "effects": [],
            "valid": True,
            "draft_revision": detail["draft_revision"],
        }
    elif path.endswith("/automations/fixture/simulate"):
        data = {
            "path": [
                {
                    "position_id": 1,
                    "node_id": "decision",
                    "action": "decision",
                    "branch": "high",
                    "at": "2026-03-29T01:00:00Z",
                }
            ],
            "limitations": "Prova",
            "stopped_reason": "completed",
        }
    elif path.endswith("/contacts"):
        data = {
            "data": [
                {
                    "id": "contact-demo",
                    "given_name": "Ada",
                    "family_name": "Riva",
                    "emails": [{"is_primary": True, "email": "ada@example.test"}],
                }
            ],
            "next_cursor": None,
        }
    elif path.endswith("/automations/fixture/draft"):
        detail.update(
            draft_graph=body["graph"], draft_revision=detail["draft_revision"] + 1
        )
        data = detail
    elif path.endswith("/preview"):
        data = dict(output={"total": 24}, logs=["checked"], requests=0, elapsed_ms=4)
    elif path.endswith("/automationRuntime/settings"):
        settings.update(
            daily_limit=body["daily_limit"], generation=settings["generation"] + 1
        )
        data = settings
    elif "/automationRuntime/destinations/" in path:
        dest = {
            k: v
            for k, v in body.items()
            if k not in ("expected_revision", "credential")
        }
        dest.update(id=path.rsplit("/", 1)[1], revision=1, credential_header=None)
        catalog["destinations"] = [dest]
        data = dest
    elif path.endswith("/automationRuntime/libraries"):
        lib = dict(
            name=body["name"],
            version=body["version"],
            state="ready",
            license="MIT",
            bytes=42,
            digest="fixture",
            last_error=None,
        )
        catalog["libraries"] = [lib]
        data = lib
    elif path.endswith("/holds"):
        data = {
            "items": [
                dict(
                    execution_key="position:0",
                    idempotency_key="order-reference-a",
                    ordinal=0,
                    state="diverged",
                    started_at=0,
                    automation_id="fixture",
                    step_id="script",
                    destination_id="orders",
                    enrollment_id="demo",
                )
            ],
            "total": 1,
            "page": 1,
            "restore_review": None,
        }
    elif path.endswith("/inventory"):
        data = {"items": [], "total": 0, "page": 1}
    elif path.endswith("/automationSettings"):
        data = dict(time_zone="Europe/Rome")
    elif path.endswith("/directory"):
        data = {"members": []}
    elif path.endswith("/outboundHold") or path.endswith("/profile"):
        data = {}
    route.fulfill(json=data)


with sync_playwright() as pw:
    browser = pw.chromium.launch()
    context = browser.new_context(
        viewport={"width": 1366, "height": 910}, locale="it-IT"
    )
    page = context.new_page()
    page.route(URL + "/api/**", api)
    page.route_web_socket(
        "**/lock",
        lambda ws: ws.send(
            '{"type":"state","role":"holder","holder":null,"waiting":0}'
        ),
    )
    page.on("pageerror", lambda err: browser_errors.append(str(err)))
    page.goto(URL + "/t/demo/automations/runtime")
    expect(page.get_by_label("Esecuzioni giornaliere massime")).to_be_visible(
        timeout=60000
    )
    page.get_by_label("Esecuzioni giornaliere massime").fill("240")
    page.get_by_role("button", name="Salva", exact=True).click()
    expect(page.get_by_label("Esecuzioni giornaliere massime")).to_have_value("240")
    page.get_by_text("Destinazioni", exact=True).filter(visible=True).first.click()
    page.get_by_role("button", name="Aggiungi destinazione").click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_label("Nome", exact=True).fill("Ordini")
    dialog.get_by_role("textbox", name="URL", exact=True).fill(
        "https://api.example.test/orders"
    )
    dialog.get_by_role("button", name="Salva", exact=True).click()
    expect(page.get_by_text("GET https://api.example.test/orders")).to_be_visible()
    page.get_by_text("Librerie npm", exact=True).filter(visible=True).first.click()
    page.get_by_label("Pacchetto npm").fill("decimal.js")
    page.get_by_label("Versione esatta").fill("10.6.0")
    page.get_by_role("button", name="Prepara pacchetto").click()
    expect(page.get_by_text("decimal.js@10.6.0")).to_be_visible()
    if screens:
        page.screenshot(path=screens / "crm-librerie.png")
    page.get_by_text("Operazioni da verificare", exact=True).filter(
        visible=True
    ).first.click()
    page.get_by_role("button", name="Verifica operazione").click()
    review = page.get_by_role("dialog")
    expect(review.get_by_text("order-reference-a")).to_be_visible()
    expect(review.get_by_role("button", name="Copia")).to_be_visible()
    review.get_by_role("combobox").click()
    expect(page.get_by_role("option", name="Chiudi la posizione")).to_be_visible()
    expect(
        page.get_by_role("option", name="Nessun invio, autorizza un nuovo tentativo")
    ).to_have_count(0)
    page.goto(URL + "/t/demo/automations/fixture")
    page.get_by_test_id("open-sequence-seq").click(timeout=30000)
    page.get_by_test_id("step-row").first.click()
    page.get_by_role("button", name="Apri editor JavaScript").click()
    editor = page.get_by_role("dialog").last
    expect(editor.locator(".cm-content")).to_contain_text("return { total:")
    if screens:
        page.screenshot(path=screens / "crm-editor.png")
    editor.locator(".cm-content").fill("inputData.")
    editor.locator(".cm-content").press("Control+Space")
    expect(editor.get_by_role("option", name="amount")).to_be_visible()
    editor.locator(".cm-content").press("Escape")
    editor.locator(".cm-content").fill("return { total: inputData.amount * 2 };")
    editor.get_by_role("button", name="Dati in ingresso", exact=True).click()
    expect(editor.get_by_label("Nome", exact=True)).to_have_value("amount")
    editor.get_by_role("button", name="Risorse autorizzate", exact=True).click()
    expect(editor.get_by_text("decimal.js@10.6.0", exact=False)).to_be_visible()
    editor.get_by_role("switch", name="Ordini", exact=False).click()
    editor.get_by_role("button", name="Prova", exact=True).click()
    editor.get_by_role("switch", name="Usa un contatto esistente").click()
    editor.get_by_role("button", name="Ada Riva", exact=False).click()
    editor.get_by_role("button", name="Esegui prova").click()
    expect(editor.get_by_text('"total": 24', exact=False)).to_be_visible()
    expect(editor.get_by_text("checked", exact=True)).to_be_visible()
    editor.get_by_role("button", name="Simula il percorso con questo risultato").click()
    expect(editor.get_by_text("decision → high", exact=False)).to_be_visible()
    assert any(
        p.endswith("/simulate")
        and b["step_outputs"] == {"script": {"total": 24}}
        and b["contact_id"] == "contact-demo"
        for _, p, b in requests
        if b
    )
    assert any(
        p.endswith("/preview")
        and b["inputData"] == {"amount": 12}
        and len(b["step"]["destination_ids"]) == 1
        for _, p, b in requests
        if b
    )
    assert (
        settings["daily_limit"] == 240
        and catalog["destinations"][0]["url"] == "https://api.example.test/orders"
    )
    page.set_viewport_size({"width": 375, "height": 812})
    expect(editor.get_by_role("button", name="Esegui prova")).to_be_visible()
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    editor.get_by_text("decision → high", exact=False).scroll_into_view_if_needed()
    if screens:
        page.screenshot(path=screens / "crm-prova-mobile.png")
    editor.get_by_role("button", name="Usa questi campi come uscite").click()
    editor.get_by_role("button", name="Dati in uscita", exact=True).click()
    expect(editor.get_by_label("Percorso JSON", exact=False).nth(0)).to_have_value("[]")
    expect(editor.get_by_label("Percorso JSON", exact=False).nth(1)).to_have_value(
        '["total"]'
    )
    page.set_viewport_size({"width": 1366, "height": 910})
    page.goto(URL + "/t/demo/automations/fixture")
    page.get_by_test_id("node-decision").click()
    page.get_by_role("button", name="Aggiungi una condizione su un risultato").click()
    expect(page.get_by_role("combobox", name="Operatore")).to_be_visible()

    def saved_mixed_rule(response):
        if (
            not response.url.endswith("/automations/fixture/draft")
            or response.request.method != "PUT"
        ):
            return False
        decision = next(
            n
            for n in response.request.post_data_json["graph"]["nodes"]
            if n["id"] == "decision"
        )
        return decision["branches"][0].get("when", {}).get("type") == "group"

    with page.expect_response(saved_mixed_rule):
        page.get_by_role("button", name="Campo del contatto", exact=True).click()
    branch = next(n for n in detail["draft_graph"]["nodes"] if n["id"] == "decision")[
        "branches"
    ][0]
    assert branch["filter"]["conditions"] == []
    assert [c["type"] for c in branch["when"]["conditions"]] == ["output", "contact"]
    assert branch["when"]["conditions"][0]["step_id"] == "script"
    assert not browser_errors, browser_errors
    print(
        "OK · Impostazioni, destinazione, pacchetto, CodeMirror, mapping, risorse, anteprima e telefono"
    )
    browser.close()
