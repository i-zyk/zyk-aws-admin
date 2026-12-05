#!/usr/bin/env bash
set -euo pipefail

fail() {
  printf '%s\n' "$*" >&2
  exit 1
}

build_id=${1:-}
[[ $build_id =~ ^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$ ]] ||
  fail "Usage: bash infra/android-release/publish.sh <EAS build ID>"

project_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../apps/native" && pwd)
signer_sha256="46327d260c5b493cf078b7367a6a2830eaf3793bdc5e2348d64afa6d2347f58f"
eas_cli=${EAS_CLI:-eas}
build_tools=${ANDROID_BUILD_TOOLS:-}
aapt=${build_tools:+$build_tools/}aapt
apksigner=${build_tools:+$build_tools/}apksigner
for tool in "$eas_cli" "$aapt" "$apksigner" aws curl jq shasum; do
  command -v "$tool" >/dev/null || fail "Missing required tool: $tool"
done
export AWS_REGION="${AWS_REGION:-us-east-2}"

build=$(cd "$project_dir" && "$eas_cli" build:view "$build_id" --json)
if ! jq -e '.platform == "ANDROID" and .status == "FINISHED" and .buildProfile == "apk-release"' <<<"$build" >/dev/null; then
  fail "Expected a finished Android build from the apk-release profile."
fi
version=$(jq -er '.appVersion' <<<"$build")
version_code=$(jq -er '.appBuildVersion' <<<"$build")
[[ $version =~ ^[0-9]+\.[0-9]+\.[0-9]+$ && $version_code =~ ^[1-9][0-9]*$ ]] ||
  fail "Invalid version or Android versionCode in EAS build."
artifact_url=$(jq -er '.artifacts.applicationArchiveUrl // .artifacts.buildUrl' <<<"$build")

outputs=$(aws cloudformation describe-stacks --stack-name zyk-aws-admin-android-downloads \
  --query 'Stacks[0].Outputs' --output json)
bucket=$(jq -er '.[] | select(.OutputKey == "ReleaseBucketName").OutputValue' <<<"$outputs")
site_url=$(jq -er '.[] | select(.OutputKey == "DownloadSiteUrl").OutputValue' <<<"$outputs")
filename="gitspace-$version-$version_code.apk"
key="android/releases/$version_code/$build_id/$filename"

index_condition=(--if-none-match '*')
if index=$(aws s3api head-object --bucket "$bucket" --key index.html --output json 2>/dev/null); then
  current_version_code=$(jq -er '.Metadata["version-code"]' <<<"$index")
  current_build_id=$(jq -er '.Metadata["build-id"]' <<<"$index")
  [[ $current_version_code =~ ^[1-9][0-9]*$ ]] || fail "Invalid published versionCode."
  if (( version_code < current_version_code )) ||
    [[ $version_code == "$current_version_code" && $build_id != "$current_build_id" ]]; then
    fail "The download page already points to versionCode $current_version_code."
  fi
  index_condition=(--if-match "$(jq -er '.ETag' <<<"$index")")
fi

tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/gitspace-release.XXXXXX")
staging_key="staging/$build_id/${tmp_dir##*/}/$filename"
staging_version=""
cleanup() {
  if [[ -n $staging_version ]]; then
    aws s3api delete-object --bucket "$bucket" --key "$staging_key" \
      --version-id "$staging_version" >/dev/null ||
      printf 'Could not remove staging object %s\n' "$staging_key" >&2
  fi
  for file in "$tmp_dir/$filename" "$tmp_dir/cloudfront.apk" "$tmp_dir/index.html" "$tmp_dir/live.html"; do
    [[ ! -f $file ]] || rm -- "$file"
  done
  rmdir -- "$tmp_dir"
}
trap cleanup EXIT
apk="$tmp_dir/$filename"
curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' \
  --retry 2 --max-time 300 --output "$apk" "$artifact_url"
signatures=$("$apksigner" verify --print-certs "$apk")
[[ $(awk '/certificate SHA-256 digest:/ {print $NF}' <<<"$signatures") == "$signer_sha256" ]] ||
  fail "APK signature does not match the GitSpace signing certificate."
badging=$("$aapt" dump badging "$apk")
[[ $badging == "package: name='izyk.gitspace' versionCode='$version_code' versionName='$version'"* ]] ||
  fail "APK package or version does not match the EAS release."

sha256=$(shasum -a 256 "$apk" | awk '{print $1}')
if ! aws s3api head-object --bucket "$bucket" --key "$key" >/dev/null 2>&1; then
  # Let the transfer manager retry individual parts before publishing the final key.
  aws s3 cp "$apk" "s3://$bucket/$staging_key" --checksum-algorithm SHA256 --only-show-errors
  staging_version=$(aws s3api head-object --bucket "$bucket" --key "$staging_key" \
    --query VersionId --output text)
  [[ -n $staging_version && $staging_version != None && $staging_version != null ]] ||
    fail "Staged APK is missing an S3 version ID."
  source_version=$(jq -rn --arg version "$staging_version" '$version | @uri')
  if ! aws s3api copy-object --bucket "$bucket" --key "$key" \
    --copy-source "$bucket/$staging_key?versionId=$source_version" \
    --if-none-match '*' --metadata-directive REPLACE --metadata "sha256=$sha256" \
    --content-type application/vnd.android.package-archive \
    --content-disposition "attachment; filename=\"$filename\"" \
    --cache-control 'public, max-age=31536000, immutable' >/dev/null; then
    printf 'Checking whether the same build was published concurrently.\n' >&2
  fi
fi

download_url="$site_url$key"
curl --fail --silent --show-error --retry 2 --max-time 300 \
  --output "$tmp_dir/cloudfront.apk" "$download_url"
cmp -s "$apk" "$tmp_dir/cloudfront.apk" || fail "CloudFront download does not match the signed APK."

cat >"$tmp_dir/index.html" <<HTML
<!doctype html>
<html lang="zh-CN">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>下载 GitSpace Android</title>
<style>
  :root { color-scheme: light dark; font-family: system-ui, sans-serif; }
  body { margin: 0; }
  main { max-width: 36rem; margin: 12vh auto; padding: 1.5rem; }
  .download { display: inline-block; background: #174abe; color: white; padding: .75rem 1rem;
    border-radius: .5rem; font-weight: 600; text-decoration: none; }
  .download:hover { background: #10368e; }
  code { overflow-wrap: anywhere; }
</style>
<main>
  <h1>GitSpace Android</h1>
  <p>版本 ${version}（构建 ${version_code}）</p>
  <a class="download" href="/${key}" download>下载 APK</a>
  <p>下载后打开安装包，按 Android 系统提示完成安装。</p>
  <details><summary>SHA-256 校验值</summary><code>${sha256}</code></details>
</main>
</html>
HTML
aws s3api put-object --bucket "$bucket" --key index.html --body "$tmp_dir/index.html" \
  "${index_condition[@]}" --metadata "version-code=$version_code,build-id=$build_id" \
  --content-type 'text/html; charset=utf-8' --cache-control no-store >/dev/null

curl --fail --silent --show-error --retry 2 --max-time 30 --output "$tmp_dir/live.html" "$site_url"
cmp -s "$tmp_dir/index.html" "$tmp_dir/live.html" || fail "CloudFront download page does not match the published release."
printf 'Download page: %s\nAPK: %s\nSHA-256: %s\n' "$site_url" "$download_url" "$sha256"
