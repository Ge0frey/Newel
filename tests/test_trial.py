"""The seven-day trial: which sealed sets count."""

import datetime as dt
import hashlib
import json
import re
import subprocess
from pathlib import Path

import pytest

from newel import trial

WORKFLOW = Path(__file__).parent.parent / ".github" / "workflows" / "trial.yml"
SETS = ("2026-12-24T04", "2026-12-25T10", "2026-12-26T09", "2026-12-26T22", "2026-12-27T09")


@pytest.fixture
def folder(tmp_path, monkeypatch):
    lines = []
    for name in SETS:
        body = json.dumps({"start": f"{name}:00Z"}).encode()
        (tmp_path / f"{name}.json").write_bytes(body)
        lines.append(f"{hashlib.sha256(body).hexdigest()}  {name}.json\n")
    (tmp_path / "SHA256SUMS").write_text("".join(lines))
    monkeypatch.setattr(trial, "FOLDER", tmp_path)
    monkeypatch.setattr(trial, "SUMS", tmp_path / "SHA256SUMS")
    monkeypatch.setattr(trial, "now", lambda: dt.datetime(2027, 1, 3, tzinfo=dt.UTC))
    return tmp_path


def test_a_second_set_for_the_same_day_never_counts(folder, monkeypatch, capsys):
    """GitHub started a job after midnight, so two sets were sealed for buoys starting on 26 December."""
    graded = []

    def grade_day(path):
        graded.append(path.stem)
        return [(b, 15, 10.0 if b == "guess" else 11.0, 12.0, False) for b in (*trial.MIX, "guess")], 0

    monkeypatch.setattr(trial, "grade_day", grade_day)
    trial.grade()
    said = capsys.readouterr().out
    assert graded == [s for s in SETS if s != "2026-12-26T22"]
    assert "2026-12-26T22.json: a second set for 2026-12-26, so it doesn't count" in said
    assert "longer than the simple guess on 4 of 4 days" in said


def test_a_set_that_was_changed_stops_the_grading(folder):
    (folder / "2026-12-24T04.json").write_text("{}")
    with pytest.raises(SystemExit, match="2026-12-24T04.json was changed"):
        trial.grade()


@pytest.mark.parametrize(
    ("clock", "more", "says"),
    [
        ("2026-12-28 00:56", (), "Today is sealed already."),  # late: its buoys would start on the 27th
        ("2026-12-28 05:23", (), "seal"),
        ("2026-12-28 23:59", ("2026-12-28T03",), "Today is sealed already."),
        ("2026-12-29 12:00", ("2026-12-28T03",), "seal"),  # six sets, five days
        ("2026-12-31 05:23", ("2026-12-28T03", "2026-12-29T03", "2026-12-30T03"), "All seven days are sealed."),
    ],
)
def test_the_job_on_github_seals_once_for_each_day(folder, tmp_path, clock, more, says):
    """Runs the workflow's own lines up to the seal, with the clock set."""
    for name in more:
        (folder / f"{name}.json").write_text("{}")
    step = re.search(r"- name: Seal today\n\s+run: \|\n(.*?)\n\s+uv run", WORKFLOW.read_text(), re.S)[1]
    date = f'date() {{ command date -u -d "{clock} UTC 2 hours ago" "${{@: -1}}"; }}\n'
    assert 'date -u -d "2 hours ago" +%F' in step
    ran = subprocess.run(
        ["bash", "-e", "-o", "pipefail", "-c", f"{date}{step}\necho seal"],
        env={"NEWEL_TRIAL": str(folder), "PATH": "/usr/bin:/bin"},
        capture_output=True,
        text=True,
        check=True,
    )
    assert ran.stdout.splitlines()[-1] == says
