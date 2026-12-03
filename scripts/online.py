"""Launch the local Orbitarium viewer and orbit data service."""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "src"))
from orbitarium.desktop import main

if __name__ == "__main__":
    main()
