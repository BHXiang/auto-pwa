#!/usr/bin/env python3
"""Regenerate data/pdg.json from the OFFICIAL PDG package (pdg-2026, bundled
sqlite) merged with the curated seed table.

    <ctpwa env>/bin/python scripts/fetch_pdg.py

Per existing entry: name is converted to the PDG spelling (f(0)(1500) ->
f_0(1500), K* -> K^*), queried via PdgApi; hits update mass/width AND add
mass_error/width_error (drives tolerance checks and float-policy ranges),
J/P from the sqlite quantum columns, and the newest individual MASS
measurements (value/errors/stat/syst/used_in_average + DOI/Inspire refs,
see extract_measurements). Unmatched entries keep their current values
(status stays "seed"); matched become status "pdg".
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
from pathlib import Path

import pdg
from pdg import PdgApi

HERE = Path(__file__).resolve().parent
OUT = HERE.parent / "data" / "pdg.json"
OUT_NEXT = HERE.parent / "data" / "pdg.json.next"
QUERY = HERE.parent / "data" / "pdg-query-names.json"
LOCAL = HERE.parent / "data" / "local-states.json"

DB = Path(pdg.__file__).resolve().parent / "pdg.sqlite"


def to_pdg_name(name: str) -> str:
    """Convert our id/alias spelling to the PDG package spelling."""
    s = name
    s = s.replace("*", "^*")  # K*(892) -> K^*(892)
    s = re.sub(r"\((\d)\)", r"_\1", s)  # f(0)(1500) -> f_0(1500)
    s = re.sub(r"[+-]$", "", s)  # drop charge suffix (fuzzy match adds it back)
    return s


def parse_j(j_raw: str | None) -> float | None:
    """J from a PDG quantum_j string: '0', '1', '3/2', '11/2', ..."""
    if not j_raw:
        return None
    s = str(j_raw).strip()
    if "/" in s:
        num, _, den = s.partition("/")
        try:
            return float(num) / float(den)
        except (TypeError, ValueError):
            return None
    try:
        return float(s)
    except ValueError:
        return None


def quantum_jp(name: str) -> tuple[float, int] | None:
    """J, P from the sqlite quantum columns for the exact pdg name."""
    con = sqlite3.connect(str(DB))
    try:
        row = con.execute(
            "SELECT quantum_j, quantum_p FROM pdgparticle WHERE name=?", (name,)
        ).fetchone()
        if not row:
            return None
        j_raw, p_raw = row
        j = parse_j(j_raw)
        if j is None or not p_raw:
            return None
        return j, 1 if p_raw == "+" else -1
    finally:
        con.close()


def property_gev(prop) -> tuple[float, float] | None:
    """(value, error) in GeV from a PdgMass/PdgWidth property.

    Baryon resonances are frequently quoted as a RANGE: ``value`` is None and
    ``value_text`` looks like '150 to 250 to 400'. Fall back to the central
    number of that range so half-integer-spin states still get a usable seed
    mass/width (the meson sector has single summary values).
    """
    scale = 0.001 if "MeV" in (getattr(prop, "units", "") or "") else 1.0
    value = getattr(prop, "value", None)
    if value is None:
        nums = re.findall(r"[-+]?\d*\.?\d+", getattr(prop, "value_text", "") or "")
        if len(nums) >= 2:
            value = float(nums[len(nums) // 2])  # central of 'a to b to c'
    if value is None:
        return None
    err = max(
        getattr(prop, "error_positive", None) or 0.0,
        getattr(prop, "error_negative", None) or 0.0,
    )
    return float(value) * scale, float(err) * scale


def summary_value(particle, kind: str) -> tuple[float, float] | None:
    """Summary mass/width, including PDG entries quoted as a range."""
    if kind == 'M':
        direct = particle.mass
        if direct:
            return float(direct), float(getattr(particle, 'mass_error', None) or 0.0)
        properties = particle.masses()
    else:
        direct = particle.width
        if direct:
            return float(direct), float(getattr(particle, 'width_error', None) or 0.0)
        properties = particle.widths()
    for prop in properties:
        got = property_gev(prop)
        if got is not None:
            return got
    return None


def discover_baryons(api) -> list[dict]:
    """Seed entries for the N* / Delta* families (half-integer J).

    The curated table historically covered the meson sector only, so any
    analysis with a baryon in the final state (p pbar eta, K Lambda, ...)
    could not propose an N* or Delta*: every half-integer-J candidate failed
    the 'not-on-pdg' gate. Names, J and P come from the official PDG sqlite;
    mass/width from the summary property (range central when the PDG quotes
    a range). These entries are enriched like every other seed entry.
    """
    con = sqlite3.connect(str(DB))
    try:
        rows = con.execute(
            "SELECT name, quantum_j, quantum_p FROM pdgparticle "
            "WHERE (name LIKE 'N(%' OR name LIKE 'Delta(%') "
            "AND quantum_j IS NOT NULL AND quantum_p IS NOT NULL"
        ).fetchall()
    finally:
        con.close()
    out: list[dict] = []
    seen: set[str] = set()
    for name, j_raw, p_raw in rows:
        j = parse_j(j_raw)
        if j is None or not p_raw or name in seen:
            continue
        seen.add(name)
        entry: dict = {
            "id": name,
            "aliases": [],
            "jp": {"j": int(j) if float(j).is_integer() else j, "p": 1 if p_raw == "+" else -1},
            "mass": 0.0,
            "width": 0.0,
            "status": "pdg",
            "decayModes": [],
        }
        try:
            for cand in api.get_particles_by_name(name):
                if cand.name != name:
                    continue
                for prop in cand.masses():
                    got = property_gev(prop)
                    if got:
                        entry["mass"] = round(got[0], 6)
                        if got[1]:
                            entry["mass_error"] = round(got[1], 6)
                        break
                for prop in cand.widths():
                    got = property_gev(prop)
                    if got:
                        entry["width"] = round(got[0], 6)
                        if got[1]:
                            entry["width_error"] = round(got[1], 6)
                        break
                break
        except Exception:
            pass
        # A baryon with no mass value is a "further state" (PDG lists the name
        # but publishes no average).  Keeping it with mass 0.0 would make
        # validate_add compare every sensible proposal against 0 GeV; those
        # states are exported through furtherStates instead.
        if entry["mass"]:
            out.append(entry)
    return out


def normalize_seed_name(s: str) -> str:
    return re.sub(r"[^a-z0-9]", "", s.lower())


def extract_particles(api) -> dict[str, dict]:
    """mcid-keyed particle table for identity / symmetry checks.

    Key = signed Monte-Carlo ID — the community "PDGID" (K+ = 321, K- = -321,
    pi0 = 111, J/psi = 443, Lambda = 3122, K(S)0 = 310). This is what the
    tooling resolves `Particles.<name>.pdgid` against, and it is what makes
    the symmetry questions decidable from data instead of naming heuristics:

      - identical  : same mcid
      - conjugate  : `conjugate` (antiparticle mcid)
      - self-conj. : `selfConjugate` (PDG cc_type == 'S')

    ⚠ C is stored ONLY for self-conjugate states. The sqlite `quantum_c`
    column also carries values for charged multiplet members (rho(770)+ -> '-',
    a_2(1320)+ -> '+') where C is physically undefined, so `selfConjugate`
    is the gate and `c` only carries the value. '?' = unknown, never a value.

    ⚠ `PdgParticle.antiparticle` raises PdgNoDataError for states with no
    distinct antiparticle block (K(S)0/K(L)0) — handled, `conjugate` stays
    unset for those.

    Restricted to mesons/baryons/leptons/gamma: quarks, gluons, nuclei and BSM
    entries are irrelevant to partial-wave analyses and would only bloat the
    shipped JSON (~71 KB for 599 entries).
    """
    con = sqlite3.connect(str(DB))
    try:
        rows = con.execute(
            "SELECT name, mcid, cc_type, charge, quantum_j, quantum_p, "
            "quantum_c, quantum_g, quantum_i FROM pdgparticle WHERE mcid IS NOT NULL"
        ).fetchall()
    finally:
        con.close()

    out: dict[str, dict] = {}
    for name, mcid, cc_type, charge, j_raw, p_raw, c_raw, g_raw, i_raw in rows:
        try:
            p = api.get_particle_by_mcid(int(mcid))
        except Exception:
            continue
        if not (p.is_meson or p.is_baryon or p.is_lepton or name == "gamma"):
            continue
        self_conj = cc_type == "S"
        entry: dict = {"name": name, "ccType": cc_type, "selfConjugate": self_conj}
        if charge is not None:
            entry["charge"] = charge
        # Mass in GeV (summary property). Some states (K(L)0, ...) have no
        # mass property and raise — omit rather than fail.
        try:
            mass = p.mass
            if mass:
                entry["mass"] = round(float(mass), 6)
        except Exception:
            pass
        j = parse_j(j_raw)
        if j is not None:
            entry["j"] = int(j) if float(j).is_integer() else j
        if p_raw in ("+", "-"):
            entry["p"] = 1 if p_raw == "+" else -1
        if self_conj:
            if c_raw in ("+", "-"):
                entry["c"] = 1 if c_raw == "+" else -1
            if g_raw in ("+", "-"):
                entry["g"] = 1 if g_raw == "+" else -1
        else:
            try:
                anti = p.antiparticle
                if (
                    anti is not None
                    and anti.mcid is not None
                    and int(anti.mcid) != int(mcid)
                ):
                    entry["conjugate"] = int(anti.mcid)
            except Exception:
                # K(S)0 / K(L)0: no distinct antiparticle block (the API goes
                # looking for -310 and raises). Leave `conjugate` unset.
                pass
        if i_raw not in (None, "?"):
            entry["i"] = i_raw
        out[str(int(mcid))] = entry
    return out


def generic_alias(name: str) -> str | None:
    """Neutral PDG `phi(2170)0` -> analysis spelling `phi(2170)`."""
    return name[:-1] if name.endswith(")0") else None


def extract_further_states(api) -> list[dict]:
    """PDG-listed hadrons WITHOUT a usable (J^P, mass) pair.

    These are the "OMITTED FROM SUMMARY TABLE" entries and the states whose
    J^P is still "?" — PDG knows they exist, but publishes no average, so they
    can never back an amplitude.  They are exported separately so the agent can
    still see them as a low-confidence reference (mass/width to be taken from a
    measurement, with an explicit `reference`).

    `reason` tells the caller what is missing:
      - no-summary-mass : J^P known, no summary mass (rho(1900), Delta(1750), ...)
      - no-jp           : mass known, J^P undetermined (K(1630), D*(2640), ...)
      - no-jp-and-mass  : name-only entry (B_c(1P), ...)
    """
    out: dict[str, dict] = {}
    for group in api.get_particles():
        for p in group:
            if not (p.is_meson or p.is_baryon):
                continue  # quarks/leptons/gauge/BSM: never amplitude states
            j = parse_j(p.quantum_J)
            jp = None
            if j is not None and p.quantum_P in ("+", "-"):
                jp = {"j": int(j) if float(j).is_integer() else j, "p": 1 if p.quantum_P == "+" else -1}

            def summary(prop: str):
                try:
                    value = summary_value(p, prop)
                except Exception:
                    return None
                return None if value is None else round(value[0], 6)

            mass, width = summary("M"), summary("G")
            if jp is not None and mass is not None:
                continue  # belongs to the resonance table
            reason = (
                "no-jp-and-mass"
                if (jp is None and mass is None)
                else ("no-jp" if jp is None else "no-summary-mass")
            )
            entry: dict = {"id": p.name, "aliases": [], "reason": reason}
            try:
                # pdg-2026 spells the identifier "M170/2026"; keep the bare id.
                entry["pdgid"] = str(p.pdgid).split("/")[0]
            except Exception:
                pass
            alias = generic_alias(p.name)
            if alias:
                entry["aliases"].append(alias)
            if jp is not None:
                entry["jp"] = jp
            if mass is not None:
                entry["mass"] = mass
            if width is not None:
                entry["width"] = width
            if p.self_conjugate and p.quantum_C in ("+", "-"):
                entry["c"] = 1 if p.quantum_C == "+" else -1
            try:
                entry["hasListings"] = bool(list(p.masses())) or bool(list(p.widths()))
            except Exception:
                entry["hasListings"] = False
            out[entry["id"]] = entry
    return sorted(out.values(), key=lambda e: (e.get("mass", 0.0), e["id"]))


def quantum_c(name: str) -> int | None:
    """C parity (+1/-1) for self-conjugate (neutral) states, else None.

    The sqlite quantum_c column is authoritative but also carries values for
    charged multiplet members (e.g. rho(770)+), where C is physically
    undefined — we only accept charge == 0 rows. Non-C-eigenstates (K0, D0,
    B0, K(S)0, ...) have NULL quantum_c and stay None, which is exactly the
    conservative behavior the plugin wants.
    """
    con = sqlite3.connect(str(DB))
    try:
        row = con.execute(
            "SELECT charge, quantum_c FROM pdgparticle WHERE name=?", (name,)
        ).fetchone()
        # '?' is the "unknown" sentinel (K(3100), X(3940), ...) — never a value.
        if not row or row[0] != 0.0 or row[1] not in ("+", "-"):
            return None
        return 1 if row[1] == "+" else -1
    finally:
        con.close()


def extract_measurements(particle, max_n: int = 6) -> list[dict]:
    """Individual MASS measurements (newest first), converted to GeV.

    PdgParticle.mass_measurements() yields one PdgMeasurement per experiment;
    each carries technique/comment/reference (DOI, Inspire ID, year) and a
    PdgValue with value/errors (stat & syst separated) plus used_in_average.
    Values come in MeV from the database; GeV is the plugin convention.
    """
    out: list[dict] = []
    try:
        for m in particle.mass_measurements():
            try:
                v = m.get_value()
            except Exception:
                continue
            value = getattr(v, "value", None)
            if value is None:
                continue
            unit = getattr(v, "unit_text", "") or ""
            scale = 0.001 if "MeV" in unit else 1.0
            ref = getattr(m, "reference", None)
            year = None
            if ref is not None:
                try:
                    year = int(getattr(ref, "publication_year", None) or 0) or None
                except (TypeError, ValueError):
                    year = None
            entry: dict = {
                "year": year,
                "publication": getattr(ref, "publication_name", None) if ref else None,
                "doi": getattr(ref, "doi", None) if ref else None,
                "inspireId": getattr(ref, "inspire_id", None) if ref else None,
                "technique": getattr(m, "technique", None) or None,
                "comment": (getattr(m, "comment", None) or "")[:80] or None,
                "value": round(float(value) * scale, 6),
            }
            for src, dst in [
                ("error_positive", "errorPositive"),
                ("error_negative", "errorNegative"),
                ("stat_error_positive", "statError"),
                ("syst_error_positive", "systError"),
            ]:
                raw = getattr(v, src, None)
                if raw is not None:
                    entry[dst] = round(float(raw) * scale, 6)
            entry["usedInAverage"] = bool(getattr(v, "used_in_average", False))
            out.append({k: x for k, x in entry.items() if x is not None})
            if len(out) >= max_n:
                break
    except Exception:
        # Measurements are enrichment, never a hard failure.
        pass
    return out


def main() -> int:
    db_url = f"sqlite:///{DB}"
    api = PdgApi(db_url)
    # **输入 = 查询名单**（不再从输出文件里读种子：那会让手改的内容自动"转正"）
    seed = json.loads(QUERY.read_text())["resonances"]
    # Preserve existing official entries when a spelling/API lookup misses.
    # A miss is not evidence that an already curated PDG state disappeared;
    # dropping it would silently erase half the table on a sync.
    existing = {}
    if OUT.exists():
        existing = {e["id"]: e for e in json.loads(OUT.read_text())["resonances"]}
    # Start from the curated previous entry, not just id/aliases.  Otherwise a
    # PDG hit without a summary width would erase a previously curated width.
    for seed_index, e in enumerate(seed):
        previous = existing.get(e["id"])
        if previous is not None:
            seed[seed_index] = {**previous, **e}

    # Merge the baryon sector (idempotent): the curated table is meson-only, so
    # without this every N*/Delta* proposal is rejected as 'not-on-pdg'.
    known = {normalize_seed_name(e["id"]) for e in seed}
    for e in seed:
        known.update(normalize_seed_name(a) for a in e.get("aliases", []))
    added = 0
    for b in discover_baryons(api):
        if normalize_seed_name(b["id"]) in known:
            continue
        seed.append(b)
        known.add(normalize_seed_name(b["id"]))
        added += 1
    if added:
        print(f"[fetch_pdg] +{added} baryon seed entries (N*/Delta*, half-integer J)")
    # Preserve the curated order: re-sorting the whole trust anchor creates a
    # huge meaningless diff.  New states are appended by the query list.

    n_hit = n_miss = 0
    for seed_index, e in enumerate(seed):
        candidates = {e["id"], *e.get("aliases", [])}
        hit = None
        for c in candidates:
            pdg_name = to_pdg_name(c)
            try:
                found = list(api.get_particles_by_name(pdg_name))
                # Access mass eagerly: some entries (e.g. K(L)0) have no mass
                # property and throw inside the API.
                for cand in found:
                    _ = summary_value(cand, 'M')
                found = [cand for cand in found if summary_value(cand, 'M') is not None]
            except Exception:
                found = []
            if found:
                hit = found[0]
                break
        if hit is None:
            previous = existing.get(e["id"])
            if previous is not None:
                seed[seed_index] = previous
            n_miss += 1
            continue
        # Merge authoritative values; keep curated fields.
        jp = quantum_jp(hit.name)
        mass_value = summary_value(hit, 'M')
        width_value = summary_value(hit, 'G')
        # Direct PDG values update the curated entry; range fallbacks only fill
        # missing fields and never overwrite an existing curated value.
        if mass_value is not None and (e.get("mass") in (None, 0.0) or hit.mass is not None):
            e["mass"] = round(mass_value[0], 6)
            if mass_value[1]:
                e["mass_error"] = round(mass_value[1], 6)
        if width_value is not None and (e.get("width") in (None, 0.0) or hit.width is not None):
            e["width"] = round(width_value[0], 6)
            if width_value[1]:
                e["width_error"] = round(width_value[1], 6)
        if jp:
            e["jp"] = {"j": int(jp[0]) if float(jp[0]).is_integer() else jp[0], "p": jp[1]}
        c = quantum_c(hit.name)
        # Charged states (id ends with + or -) never carry C, even when the
        # API fuzzy-match returned the neutral multiplet member (e.g.
        # to_pdg_name strips the charge and "rho(770)+" resolves to the 0).
        if c is not None and not re.search(r"[+-]$", e["id"]):
            e["c"] = c
        else:
            e.pop("c", None)
        ms = extract_measurements(hit)
        if ms:
            e["measurements"] = ms
        e["status"] = "pdg"
        n_hit += 1

    # pdg.json 只放**官方命中**：未命中的名字要么是拼写问题，要么确实不在 PDG
    # （后者应登记到 data/local-states.json，而不是混进这张"官方事实"表）。
    kept = [e for e in seed if e.get("status") == "pdg"]
    dropped = [e.get("id") for e in seed if e.get("status") != "pdg"]
    out = {
        "schemaVersion": "0.6.0",
        "source": "pdg-2026 official package (pure PDG; local states live in data/local-states.json)",
        "resonances": kept,
        "furtherStates": extract_further_states(api),
        "particles": extract_particles(api),
    }
    OUT_NEXT.write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
    print(f"[fetch_pdg] {len(kept)} PDG entries prepared ({n_hit} enriched); "
          f"particles table: {len(out['particles'])} mcids -> {OUT_NEXT}")
    if dropped:
        print(f"[fetch_pdg] {len(dropped)} names did NOT match PDG: {', '.join(sorted(dropped))}")
        # **绝不静默丢数据**：同步必须由人确认。设 ALLOW_PDG_DROP=1 才允许丢。
        if os.environ.get("ALLOW_PDG_DROP") != "1":
            print("[fetch_pdg] ❌ 中止同步：现有 pdg.json 未被覆盖。"
                  "请检查名字转换（tex→PDG 拼写），确需丢弃请设 ALLOW_PDG_DROP=1。")
            try:
                OUT_NEXT.unlink()
            except FileNotFoundError:
                pass
            return 2
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
