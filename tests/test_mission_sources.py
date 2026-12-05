import unittest
from pathlib import Path
import sys
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"src"))
from orbitarium import mission_sources as sources


class MissionSourceTests(unittest.TestCase):
    def test_directory_keeps_intermediate_releases_between_polls(self):
        names=[f"euclid_flp_000{version}_20230701_20311005_v01.bsp" for version in [80,81,82]]
        with patch.object(sources,"links",return_value=names[:1]):
            first,inventory=sources.spk_products("euclid",0,60,{})
        with patch.object(sources,"links",return_value=names):
            later,listing=sources.spk_products("euclid",0,60,inventory)
            next_poll,_=sources.spk_products("euclid",0,60,listing)
        self.assertEqual(len(first),1)
        self.assertEqual([url.rsplit("/",1)[1] for _,_,url,_ in later],names[1:])
        self.assertEqual(len(next_poll),1)
        self.assertTrue(next_poll[0][2].endswith(names[-1]))

    def test_kernel_coverage_and_file_modified_never_manufacture_publication_or_od_cutoff(self):
        modified=sources.file_modified({"Last-Modified":"Thu, 03 Dec 2026 05:02:32 GMT"})
        p=sources.mission_product("reconstructed","test","https://example.org/spk",modified,0,60)
        self.assertEqual(p["fileModifiedUtc"],"2026-12-03T05:02:32.000Z")
        self.assertEqual(p["reconstructedThroughUtc"],p["coverageEndUtc"])
        self.assertIsNone(p["publishedUtc"])
        self.assertIsNone(p["observationCutoffUtc"])
