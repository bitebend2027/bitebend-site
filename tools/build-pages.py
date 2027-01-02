#!/usr/bin/env python3
"""Makes a real web page for every cart and pod, so search engines can find them.

Run it from anywhere after each weekly update (and whenever carts change):

    python3 -I ~/Documents/bitebend-site/tools/build-pages.py

It reads the published listings with the public, read-only key (the same one
the app uses) and writes:
    carts/<cart-id>/index.html   one page per cart
    pods/<pod>/index.html        one page per pod
    _includes/cart-list.html     the A–Z list on /carts/
Pages for carts that are no longer published are removed.
The pages also fetch live details when they open, so owners' changes show
right away even before this is run again.
"""
import html
import json
import re
import shutil
import urllib.request
from pathlib import Path

SITE = Path(__file__).resolve().parent.parent
SUPABASE_URL = "https://vuffiqzccmvqgpjhxjpm.supabase.co"
SUPABASE_KEY = "sb_publishable_2Bjmwimj6pnhwyBfhLMOhQ_LAwRi0g0"  # public by design
BASE_URL = "https://bitebend.com"
DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
EMOJI = {
    "takeoutbag.and.cup.and.straw.fill": "🥡", "fork.knife": "🍴", "flame.fill": "🔥",
    "leaf.fill": "🌿", "fish.fill": "🐟", "circle.grid.cross.fill": "🍕",
    "cup.and.saucer.fill": "☕", "sun.max.fill": "☀️", "snowflake": "❄️",
    "carrot.fill": "🥕", "square.grid.2x2.fill": "🧇", "birthday.cake.fill": "🎂",
    "water.waves": "🌊", "circle.grid.2x2.fill": "🍡",
}

def esc(value):
    """Safe text for a web page. Curly braces are escaped too, because the
    site builder (Jekyll) would otherwise treat {{ and {% as its own commands."""
    return html.escape(str(value or ""), quote=True).replace("{", "&#123;").replace("}", "&#125;")


def fetch(path):
    request = urllib.request.Request(f"{SUPABASE_URL}/rest/v1/{path}",
                                     headers={"apikey": SUPABASE_KEY, "Accept": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        return json.load(response)


def slug(text):
    return re.sub(r"[^a-z0-9]+", "-", str(text).lower().replace("'", "")).strip("-")


def safe_id(cart_id):
    """Cart ids become folder names, so only allow plain letters, numbers and dashes."""
    return bool(re.fullmatch(r"[a-z0-9][a-z0-9-]{0,80}", cart_id or ""))


def safe_url(value):
    return value if isinstance(value, str) and re.match(r"^https?://[^\s\"'<>]+$", value) else None


def safe_color(value):
    return value if re.fullmatch(r"#[0-9a-fA-F]{6}", value or "") else "#154733"


def minutes(time_text):
    hours, mins = (time_text or "0:0").split(":")[:2]
    return int(hours) * 60 + int(mins)


def clock(total):
    hour, minute = (total // 60) % 24, total % 60
    return f"{12 if hour % 12 == 0 else hour % 12}:{minute:02d} {'AM' if hour < 12 else 'PM'}"


def hours_for(cart, weekday):
    periods = sorted((h for h in cart["opening_hours"] if h["weekday"] == weekday),
                     key=lambda h: minutes(h["opens_at"]))
    if not periods:
        return "Closed"
    return ", ".join(f"{clock(minutes(h['opens_at']))} – {clock(minutes(h['closes_at']))}" for h in periods)


def price(value):
    return "" if value is None else f"${value:,.2f}"


def street_address(address):
    """'319 SW Century Dr, Bend, OR 97702 (at Base Camp)' → its parts."""
    plain = re.sub(r"\s*\(.*?\)\s*$", "", address or "").strip()
    match = re.fullmatch(r"(.+?),\s*([^,]+),\s*([A-Z]{2})\s+(\d{5})", plain)
    if not match:
        return plain, {"@type": "PostalAddress", "streetAddress": plain,
                       "addressRegion": "OR", "addressCountry": "US"}
    street, city, region, zip_code = match.groups()
    return plain, {"@type": "PostalAddress", "streetAddress": street, "addressLocality": city,
                   "addressRegion": region, "postalCode": zip_code, "addressCountry": "US"}


def json_ld(data):
    # "</" would end the script block early, so escape it.
    return ('<script type="application/ld+json">'
            + json.dumps(data, ensure_ascii=False).replace("</", "<\\/").replace("{{", "\\u007b\\u007b").replace("{%", "\\u007b%")
            + "</script>")


def front_matter(**values):
    # JSON strings are valid YAML, which keeps quotes and colons safe.
    return "---\n" + "".join(f"{key}: {json.dumps(value, ensure_ascii=False)}\n"
                             for key, value in values.items()) + "---\n"


def tile(cart, size=""):
    return (f'<div class="tile {size}" style="background:{safe_color(cart.get("placeholder_color"))}" '
            f'aria-hidden="true">{EMOJI.get(cart.get("placeholder_symbol"), "🍴")}</div>')


def row(cart):
    return (f'<a class="row" href="/carts/{cart["id"]}/">{tile(cart)}'
            f'<div class="row-text"><div class="row-name">{esc(cart["name"])}</div>'
            f'<div class="row-cuisine">{esc(cart.get("cuisine"))}</div></div>'
            f'<span class="chevron" aria-hidden="true">›</span></a>')


def instagram_handle(url):
    match = re.search(r"instagram\.com/([A-Za-z0-9._]+)", url or "", re.I)
    return f"@{match.group(1)}" if match else "Instagram"


def cart_page(cart, pod_slugs):
    name, cuisine, pod = cart["name"], cart.get("cuisine") or "Food cart", cart.get("pod_name")
    plain_address, postal = street_address(cart.get("address"))
    city = postal.get("addressLocality", "Bend")
    where = f" at {pod}" if pod else ""
    description = (f"{name}: {cuisine.lower()} food cart{where} in {city}, Oregon. "
                   f"Menu with prices, opening hours, address and directions.")
    if cart.get("summary"):
        description = f"{name}{where} in {city}, OR. {cart['summary'].rstrip('.')}. Menu, prices, hours and directions."
    lat, lng = cart["latitude"], cart["longitude"]
    website, order, instagram = (safe_url(cart.get(k)) for k in ("website_url", "order_url", "instagram_url"))
    photo = safe_url(cart.get("photo_url"))
    if photo and not photo.startswith(SUPABASE_URL):
        photo = None

    parts = ['<a class="back" href="/carts/#list">‹ All carts</a>', '<header class="cart-header">']
    parts.append(f'<img class="cart-photo" src="{esc(photo)}" alt="{esc(name)}">' if photo else
                 f'<div class="cart-placeholder" style="background:{safe_color(cart.get("placeholder_color"))}" '
                 f'aria-hidden="true">{EMOJI.get(cart.get("placeholder_symbol"), "🍴")}</div>')
    parts.append(f"<h1>{esc(name)}</h1>")
    parts.append(f'<p class="cuisine">{esc(cuisine)}</p>')
    if pod:
        parts.append(f'<p><span class="pod">at <a href="/pods/{pod_slugs[pod]}/">{esc(pod)}</a></span></p>')
    if cart.get("summary"):
        parts.append(f'<p class="summary">{esc(cart["summary"])}</p>')
    parts.append("</header>")

    menu = sorted(cart["menu_items"], key=lambda m: m.get("sort_order") or 0)
    if menu:
        items = "".join(
            f'<li><div class="menu-line"><span class="menu-name">{esc(m["name"])}</span>'
            f'<span class="menu-price">{price(m.get("price"))}</span></div>'
            + (f'<div class="menu-details">{esc(m["details"])}</div>' if m.get("details") else "") + "</li>"
            for m in menu)
        parts.append(f'<section class="card-section"><h2>{esc(name)} menu</h2><ul class="menu">{items}</ul></section>')

    if cart["opening_hours"]:
        rows = "".join(f'<tr><th scope="row">{DAYS[d - 1]}</th><td>{hours_for(cart, d)}</td></tr>' for d in range(1, 8))
        parts.append('<section class="card-section"><h2>Hours</h2>'
                     f'<table class="hours"><tbody>{rows}</tbody></table>'
                     '<p class="small">Times shown in Bend, Oregon time.</p></section>')
    else:
        parts.append('<section class="card-section"><h2>Hours</h2><p>Hours not listed.</p></section>')

    parts.append('<section class="card-section"><h2>Location</h2>'
                 + (f"<p>{esc(cart.get('address'))}</p>" if cart.get("address") else "")
                 + '<div class="buttons">'
                 f'<a class="button" href="https://maps.apple.com/?daddr={lat},{lng}" target="_blank" rel="noopener">Directions (Apple Maps)</a>'
                 f'<a class="button secondary" href="https://www.google.com/maps/dir/?api=1&amp;destination={lat},{lng}" target="_blank" rel="noopener">Directions (Google Maps)</a>'
                 "</div></section>")

    contact = []
    if order:
        contact.append(f'<a href="{esc(order)}" target="_blank" rel="noopener">🛍️ Order online</a>')
    if cart.get("phone"):
        contact.append(f'<a href="tel:{re.sub(r"[^0-9+]", "", cart["phone"])}">📞 {esc(cart["phone"])}</a>')
    if cart.get("email") and re.fullmatch(r"[^\s@<>\"]+@[^\s@<>\"]+", cart["email"]):
        contact.append(f'<a href="mailto:{esc(cart["email"])}">✉️ {esc(cart["email"])}</a>')
    if website:
        label = (f"📸 {instagram_handle(website)}" if "instagram.com" in website.lower()
                 else "🌐 " + re.sub(r"^www\.", "", re.sub(r"^https?://([^/]+).*$", r"\1", website)))
        contact.append(f'<a href="{esc(website)}" target="_blank" rel="noopener">{esc(label)}</a>')
    if instagram and instagram != website:
        contact.append(f'<a href="{esc(instagram)}" target="_blank" rel="noopener">📸 {esc(instagram_handle(instagram))}</a>')
    if contact:
        parts.append('<section class="card-section"><h2>Contact</h2><ul class="contact">'
                     + "".join(f"<li>{a}</li>" for a in contact) + "</ul></section>")
    parts.append('<p class="small">Reviews and favorites are in the <a href="/">Bite Bend iPhone app</a>.</p>')

    # Details for search engines, in the format they understand (schema.org).
    business = {
        "@context": "https://schema.org", "@type": "FoodEstablishment",
        "name": name, "url": f"{BASE_URL}/carts/{cart['id']}/",
        "address": postal, "geo": {"@type": "GeoCoordinates", "latitude": lat, "longitude": lng},
        "servesCuisine": [p.strip() for p in re.split(r"[,&/]", cuisine) if p.strip()],
    }
    if cart.get("summary"):
        business["description"] = cart["summary"]
    if photo:
        business["image"] = photo
    if cart.get("phone"):
        business["telephone"] = cart["phone"]
    same_as = [u for u in (website, instagram) if u]
    if same_as:
        business["sameAs"] = same_as
    if cart["opening_hours"]:
        business["openingHoursSpecification"] = [
            {"@type": "OpeningHoursSpecification", "dayOfWeek": DAYS[h["weekday"] - 1],
             "opens": h["opens_at"][:5], "closes": h["closes_at"][:5]} for h in cart["opening_hours"]]
    if menu:
        business["hasMenu"] = {"@type": "Menu", "hasMenuSection": {"@type": "MenuSection", "name": "Menu",
            "hasMenuItem": [dict({"@type": "MenuItem", "name": m["name"]},
                                 **({"description": m["details"]} if m.get("details") else {}),
                                 **({"offers": {"@type": "Offer", "price": f"{m['price']:.2f}", "priceCurrency": "USD"}}
                                    if m.get("price") is not None else {}))
                            for m in menu]}}
    crumbs = [("Find Carts", f"{BASE_URL}/carts/")]
    if pod:
        crumbs.append((pod, f"{BASE_URL}/pods/{pod_slugs[pod]}/"))
    crumbs.append((name, business["url"]))
    breadcrumb = {"@context": "https://schema.org", "@type": "BreadcrumbList", "itemListElement": [
        {"@type": "ListItem", "position": i + 1, "name": n, "item": u} for i, (n, u) in enumerate(crumbs)]}

    return (front_matter(layout="app", view="cart", cart_id=cart["id"],
                         title=f"{name}: menu, prices & hours ({city}, OR)",
                         description=description[:300], permalink=f"/carts/{cart['id']}/",
                         **({"image": photo} if photo else {}))
            + "\n".join(parts) + "\n" + json_ld(business) + "\n" + json_ld(breadcrumb) + "\n")


def pod_page(pod, pod_slug, carts):
    plain_address, postal = street_address(carts[0].get("address"))
    city = postal.get("addressLocality", "Bend")
    names = sorted((c["name"] for c in carts), key=str.lower)
    lat, lng = carts[0]["latitude"], carts[0]["longitude"]
    listed = ", ".join(names[:6]) + (" and more" if len(names) > 6 else "")
    body = [
        '<div class="pod-page">',
        '<a class="back" href="/carts/#list">‹ All carts</a>',
        f'<h1 class="page-title">{esc(pod)}</h1>',
        f'<p class="pod-intro">{len(carts)} food cart{"s" if len(carts) != 1 else ""} at {esc(pod)}, '
        f'{esc(plain_address)}.</p>',
        '<div class="buttons">'
        f'<a class="button" href="https://maps.apple.com/?daddr={lat},{lng}" target="_blank" rel="noopener">Directions (Apple Maps)</a>'
        f'<a class="button secondary" href="https://www.google.com/maps/dir/?api=1&amp;destination={lat},{lng}" target="_blank" rel="noopener">Directions (Google Maps)</a>'
        "</div>",
        f'<section class="group"><h2 class="group-title">Carts at {esc(pod)}</h2><div class="rows">'
        + "".join(row(c) for c in sorted(carts, key=lambda c: c["name"].lower())) + "</div></section>",
        "</div>",
    ]
    place = {"@context": "https://schema.org", "@type": "Place", "name": pod,
             "url": f"{BASE_URL}/pods/{pod_slug}/", "address": postal,
             "geo": {"@type": "GeoCoordinates", "latitude": lat, "longitude": lng},
             "containsPlace": [{"@type": "FoodEstablishment", "name": c["name"],
                                "url": f"{BASE_URL}/carts/{c['id']}/"} for c in carts]}
    return (front_matter(layout="app", view="pod", title=f"{pod} food carts ({city}, OR)",
                         description=f"The food carts at {pod} in {city}, Oregon: {listed}. "
                                     f"Menus, prices, hours and directions.",
                         permalink=f"/pods/{pod_slug}/")
            + "\n".join(body) + "\n" + json_ld(place) + "\n")


def main():
    carts = fetch("carts?select=*,menu_items(*),opening_hours(*)&is_published=eq.true")
    carts = [c for c in carts if safe_id(c.get("id"))]
    carts.sort(key=lambda c: c["name"].lower())
    pods = {}
    for cart in carts:
        if cart.get("pod_name"):
            pods.setdefault(cart["pod_name"], []).append(cart)
    pod_slugs = {pod: slug(pod) for pod in pods}

    for folder in ("carts", "pods"):
        shutil.rmtree(SITE / folder, ignore_errors=True)
    for cart in carts:
        path = SITE / "carts" / cart["id"] / "index.html"
        path.parent.mkdir(parents=True)
        path.write_text(cart_page(cart, pod_slugs), encoding="utf-8")
    for pod, members in pods.items():
        path = SITE / "pods" / pod_slugs[pod] / "index.html"
        path.parent.mkdir(parents=True)
        path.write_text(pod_page(pod, pod_slugs[pod], members), encoding="utf-8")

    # The list on /carts/: pods A–Z, then carts that aren't at a pod.
    groups = [(pod, pods[pod]) for pod in sorted(pods, key=str.lower)]
    others = [c for c in carts if not c.get("pod_name")]
    if others:
        groups.append(("Other Carts & Trucks", others))
    listing = "".join(
        '<section class="group"><h2 class="group-title">'
        + (f'<a href="/pods/{pod_slugs[title]}/">{esc(title)}</a>' if title in pod_slugs else esc(title))
        + '</h2><div class="rows">' + "".join(row(c) for c in members) + "</div></section>"
        for title, members in groups)
    (SITE / "_includes").mkdir(exist_ok=True)
    (SITE / "_includes" / "cart-list.html").write_text(listing + "\n", encoding="utf-8")
    # Links to every pod, for the home page.
    (SITE / "_includes" / "pod-links.html").write_text(
        '<ul class="pod-links">' + "".join(
            f'<li><a href="/pods/{pod_slugs[pod]}/">{esc(pod)}</a></li>' for pod in sorted(pods, key=str.lower))
        + "</ul>\n", encoding="utf-8")
    print(f"Made pages for {len(carts)} carts and {len(pods)} pods.")


if __name__ == "__main__":
    main()
