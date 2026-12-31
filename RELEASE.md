# Creed Space MCP distribution publishing

This workflow is restricted to the reviewed 2.0.1 distribution. The 1.x package at the repository root remains a compatibility fixture and cannot be published. The release is built in a clean job from the separately reviewed `distribution/` inventory. Do not merge a partial payload. The protected main checks must pass before tagging.

## Release controls

1. Protect main, enforce reviews, require both compatibility jobs and Distribution integrity, and protect the exact lightweight tag `mcp-v2.0.1`. Only reviewed main may be tagged. Verify repository-wide immutable releases and both tag-restricted protected environments. Configure npm trusted publishing for this repository and `mcp-server-release.yml` in `mcp-npm-production`. Keep long-lived npm credentials out of the publisher.
2. A protected push starts the release. The source verifier must authorize each running stage with a signed decision bound to the exact commit, package, stage, run and attempt. Configure the reviewed app ID and source signing identity independently. Private access stays on the source side. A missing approval, expired decision, ambiguous result or changed commit stops the operation.
3. Run the original 1.x matrix, validate every distribution input and runtime dependency, and smoke-test the installed 2.0.1 client. The release job packages the verified file set once for publication. The preliminary dependency pack is never published. Sign and check the tarball, SPDX document and exact release asset manifest, and require GitHub build provenance.
4. The protected GitHub release job must verify immutable settings before the protected npm job can publish. Verify the npm tarball and signed provenance for this workflow and commit. Upload the eight assets to a hidden draft. Reconfirm the private decision and public checks immediately before changing the draft to a public, immutable release.
5. An existing release is acceptable only after exact readback. Leave a failed draft private for operator review. Never move a tag, replace an uploaded version, fall back to a token, dispatch npm publication manually or publish locally.

The legacy MCP registry workflow remains separately gated. Its 1.x listing editor stops when npm advances. A separate review must bind the 2.0.1 listing to its verified npm package and immutable release before updating the directory.
