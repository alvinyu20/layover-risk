#!/usr/bin/env bash
# Publish web/ without GitHub Actions: puts its committed contents at the top of the gh-pages branch, plus an empty .nojekyll.
# Pages must be set to "Deploy from a branch", gh-pages, / (root). .nojekyll makes Pages serve the files as they are;
# without it Pages runs a Jekyll build, and that needs Actions.
# usage: scripts/publish_branch.sh [commit, default HEAD] [--dry]   (--dry builds the commit and prints it, without pushing)
set -euo pipefail
cd "$(dirname "$0")/.."
src=HEAD; dry=""
for a in "$@"; do if [ "$a" = --dry ]; then dry=1; else src=$a; fi; done
src=$(git rev-parse --verify "$src^{commit}")
git cat-file -e "$src:web/index.html"
empty=$(git hash-object -w --stdin </dev/null)
tree=$( { git ls-tree "$src:web"; printf '100644 blob %s\t.nojekyll\n' "$empty"; } | git mktree)
old=$(git ls-remote origin refs/heads/gh-pages | cut -f1)
[ -z "$old" ] || git fetch -q origin gh-pages
new=$(git commit-tree "$tree" ${old:+-p "$old"} -m "Publish web/ from $(git rev-parse --short "$src")")
echo "$new"
[ -n "$dry" ] || git push origin "$new:refs/heads/gh-pages"
