#!/bin/zsh
# 生成媒体目录直连用例所需的边界素材（输出到 fixtures/media-catalog/）
set -e
D="$(cd "$(dirname "$0")/.." && pwd)/fixtures/media-catalog"
mkdir -p "$D" && cd "$D"
img() { ffmpeg -y -loglevel error -f lavfi -i "color=c=0x3366cc:s=$2x$3" -frames:v 1 "$1"; }
img ok_500x500.jpg 500 500
img ok_500x500.png 500 500
img w300x300.jpg 300 300
img w299x300.jpg 299 300
img w6000x6000.jpg 6000 6000
img w6001x6000.jpg 6001 6000
img r_2.5to1.jpg 1000 400
img r_2.51to1.jpg 1002 400
img r_0.4.jpg 400 1000
img r_0.39.jpg 390 1000
ffmpeg -y -loglevel error -f lavfi -i "color=c=0x3366cc@0.5:s=500x500,format=rgba" -frames:v 1 alpha_500x500.png
# 体积边界：JPEG 末尾追加填充字节，解码器忽略
pad() { cp ok_500x500.jpg "$1"; local cur=$(stat -f%z "$1"); head -c $(( $2 - cur )) /dev/zero >> "$1"; }
pad size_29999999.jpg 29999999
pad size_30000000.jpg 30000000
pad size_30000001.jpg 30000001
echo "这不是图片" > fake_text.png
printf '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="100"><rect width="100" height="100" fill="red"/></svg>' > shape.svg
vid() { ffmpeg -y -loglevel error -f lavfi -i "testsrc=s=640x360:r=24:d=$2" -pix_fmt yuv420p -c:v libx264 "$1"; }
vid v_05s.mp4 5
vid v_18s.mp4 18
ffmpeg -y -loglevel error -f lavfi -i "sine=frequency=440:d=5" a_05s.mp3
ls -l "$D"
