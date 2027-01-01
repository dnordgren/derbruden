.PHONY: webp clean build deploy deploy-html deploy-static invalidate-cache drafts whatif records waivers viz luck sitstart manager-of-the-year capture-rosters playoff diaper races analytics analytics-data logs

BUCKET = derbruden.com
DISTRIBUTION_ID = E3CDWEEK40CKI2

# Local deploys use the shared static-sites IAM profile ([static-sites] in
# ~/.aws/credentials); see README "Run Deploy".
# Override on the command line if needed: make deploy AWS_PROFILE=other.
# GitHub Actions runners have no named profiles — credentials arrive as
# env vars via configure-aws-credentials — so only default the profile
# outside Actions, or every aws call fails with "profile could not be found".
ifeq ($(GITHUB_ACTIONS),)
export AWS_PROFILE ?= static-sites
endif
export AWS_REGION ?= us-east-1

# Find all jpg and png files
IMAGES := $(wildcard static/img/*.jpg) $(wildcard static/img/*.png)
# Generate target webp filenames
WEBP_FILES := $(IMAGES:%=%.webp)

webp: $(WEBP_FILES)
	@echo "All images converted to WebP"

%.jpg.webp: %.jpg
	@echo "Converting $< to WebP..."
	@cwebp -quiet -q 80 $< -o $(@:%.jpg.webp=%.webp)
	@rm $<
	@echo "Deleted original: $<"

%.png.webp: %.png
	@echo "Converting $< to WebP..."
	@cwebp -quiet -q 80 $< -o $(@:%.png.webp=%.webp)
	@rm $<
	@echo "Deleted original: $<"

deploy: deploy-html deploy-static invalidate-cache
	@echo "Deployment complete"

build:
	@echo "make build : Started"
	@echo "Inlining partials into pub/..."
	@node scripts/build.mjs
	@echo "make build : Finished"

deploy-html: build
	@echo "make deploy-html : Started"
	@echo "Deploying HTML to bucket derbruden.com..."
	@aws s3 sync pub/ s3://$(BUCKET)/ --delete --exclude "*" --include "*.html" --cache-control "public, max-age=60, stale-while-revalidate=300"
	@echo "make deploy-html : Finished"

deploy-static:
	@echo "make deploy-static : Started"
	@echo "Deploying static assets to bucket derbruden.com..."
	@aws s3 sync static/ s3://$(BUCKET)/static/ --delete --exclude "data/trades.json" --exclude "data/waivers.json" --exclude "data/alltime-records.json" --exclude "data/luck.json" --exclude "data/sit-start.json" --exclude "data/manager-of-the-year.json" --exclude "data/games.json" --exclude "data/playoff-race.json" --exclude "data/relegation.json" --exclude "data/analytics.json" --exclude "data/draft-what-if.json" --cache-control "public, max-age=31536000, immutable"
	@aws s3 cp static/data/trades.json s3://$(BUCKET)/static/data/trades.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/alltime-records.json s3://$(BUCKET)/static/data/alltime-records.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/waivers.json s3://$(BUCKET)/static/data/waivers.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/luck.json s3://$(BUCKET)/static/data/luck.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/sit-start.json s3://$(BUCKET)/static/data/sit-start.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/manager-of-the-year.json s3://$(BUCKET)/static/data/manager-of-the-year.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/playoff-race.json s3://$(BUCKET)/static/data/playoff-race.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/diaper-race.json s3://$(BUCKET)/static/data/diaper-race.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/relegation.json s3://$(BUCKET)/static/data/relegation.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/analytics.json s3://$(BUCKET)/static/data/analytics.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/data/draft-what-if.json s3://$(BUCKET)/static/data/draft-what-if.json --cache-control "public, max-age=0, must-revalidate"
	@aws s3 cp static/ico/header-icon-32.png s3://$(BUCKET)/favicon.ico --cache-control "public, max-age=31536000, immutable"
	@echo "make deploy-static : Finished"

invalidate-cache:
	@echo "make invalidate-cache : Started"
	@echo "Invalidating CloudFront cache E3CDWEEK40CKI2..."
	@aws cloudfront create-invalidation --distribution-id $(DISTRIBUTION_ID) --paths "/*"
	@echo "make invalidate-cache : Finished"

clean:
	@echo "make clean : Started"
	@echo "Removing webp files from static/img/ ..."
	@rm -f static/img/*.webp
	@echo "make clean : Finished"

power:
	@echo "make power : Started"
	@echo "Generating power rankings..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-power-rankings.js
	@echo "make power : Finished"

drafts:
	@echo "make drafts : Started"
	@echo "Generating draft history..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-drafts.js
	@echo "make drafts : Finished"

whatif:
	@echo "make whatif : Started"
	@echo "Generating 2026 draft what-if analysis..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-draft-what-if.mjs
	@echo "make whatif : Finished"

waivers:
	@echo "make waivers : Started"
	@echo "Generating waiver order and moves..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-waivers.mjs
	@echo "make waivers : Finished"

records:
	@echo "make records : Started"
	@echo "Generating all-time records..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-records.js
	@echo "make records : Finished"

viz:
	@echo "make viz : Started"
	@echo "Generating owner page charts (PF/PA dumbbell, Elo, head-to-head)..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-owner-viz.mjs
	@echo "make viz : Finished"

luck:
	@echo "make luck : Started"
	@echo "Generating Luck & All-Play ..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-luck.mjs
	@echo "make luck : Finished"
sitstart:
	@echo "make sitstart : Started"
	@echo "Generating sit/start efficiency and Manager Wins Added ..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-sit-start.mjs
	@echo "make sitstart : Finished"

manager-of-the-year:
	@node scripts/generate-manager-of-the-year.mjs $(MOTY_ARGS)

capture-rosters:
	@echo "make capture-rosters : Started"
	@echo "Capturing weekly roster snapshots ..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" LEAGUE_ID="$$LEAGUE_ID" LEAGUE_YEAR="$$LEAGUE_YEAR" node scripts/capture-rosters.mjs
	@echo "make capture-rosters : Finished"

playoff:
	@echo "make playoff : Started"
	@echo "Generating playoff race..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-playoff-race.mjs
	@echo "make playoff : Finished"
diaper:
	@echo "make diaper : Started"
	@echo "Generating diaper race..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-diaper-race.mjs
	@echo "make diaper : Finished"
races:
	@echo "make races : Started"
	@echo "Generating playoff and diaper races..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-playoff-race.mjs
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-diaper-race.mjs
	@echo "make races : Finished"

relegation:
	@echo "make relegation : Started"
	@echo "Generating divisional relegation backtest..."
	@ESPN_S2="$$ESPN_S2" SWID="$$SWID" node scripts/generate-relegation.mjs
	@echo "make relegation : Finished"
ANALYTICS_LOG_DIR ?= logs/cloudfront
CLOUDFRONT_LOG_BUCKET ?= s3://derbruden-logs/AWSLogs/354450307824/CloudFront/

logs:
	@echo "make logs : Started"
	@echo "Syncing CloudFront standard logs v2 into $(ANALYTICS_LOG_DIR) ..."
	@test -n "$(CLOUDFRONT_LOG_BUCKET)" || (echo "Set CLOUDFRONT_LOG_BUCKET (e.g. s3://derbruden-logs). See README 'Analytics'." && exit 1)
	@AWS_PROFILE=$(AWS_PROFILE) aws s3 sync $(CLOUDFRONT_LOG_BUCKET) $(ANALYTICS_LOG_DIR) --only-show-errors
	@echo "make logs : Finished"

analytics:
	@echo "make analytics : Started"
	@node scripts/analytics.mjs $(ANALYTICS_LOG_DIR)
	@echo "make analytics : Finished"

analytics-data:
	@echo "make analytics-data : Started"
	@node scripts/generate-analytics.mjs $(ANALYTICS_LOG_DIR)
	@echo "make analytics-data : Finished"
