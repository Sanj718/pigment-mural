# Pigment Mural

A picture made of 650,000 grains of pigment that slowly drift apart, drawn with WebGL 2 and no libraries. Move the
pointer over it to tend the wall and the grains settle back into place. A fan re-creation of the Mural of Souls from
the series Foundation.

![Pigment Mural](preview.jpg)

## TL;DR

**The idea 🎨** The picture is made of 650,000 tiny dots of colour, like coloured sand. Every dot knows just one
thing: its home spot in the picture.

**How it moves 🌊** An invisible river swirls slowly over the wall and pushes the dots around, so the picture melts a
little. Your mouse calms the river where it goes, and the dots go back home. New picture? The same dots fly over to
their homes in the new one.

**The tech 🛠️** The graphics card moves all the dots at once, 60 times a second, with tiny programs called shaders
(WebGL 2, no libraries). Nothing is saved between frames: each frame, every dot starts at home and asks the river where
to go.

Live: https://sanjar.dev/tinkering/mural/ · How it works, without code: [how-it-works.html](how-it-works.html)

## Run it

Open `index.html` in a browser that has WebGL 2. No build, no server: it works straight from disk.

- **‹ ›** or the arrow keys: the previous or next picture. The grains travel from one to the other.
- **Grid:** choose a picture. **Upload, or drop a file on the page:** use your own image.
- **Expand:** fill the screen, or show the whole picture.
- **i:** how it's built.

The pictures are in `pictures/`: `list.js` names them (with a thumbnail each), and each `<id>.js` holds one full
picture, loaded the first time it's chosen. Without `pictures/` the wall shows four pictures drawn in code instead.

## Use the wall in your own page

```html
<canvas id="c"></canvas>
<script src="pigment-wall.js"></script>
<script>
  const wall = pigmentWall(document.getElementById('c'));
  const picture = wall.picture(anyImageOrCanvas);
  wall.show(picture, { instant: true });
</script>
```

`example.html` is the smallest working page.

## Pigment Site

`site/` shows a real web page as a wall of pigment that you can click, scroll and type in. It needs Python 3 and
Chrome: run `python3 site/serve.py` and open http://localhost:8765/?url=https://example.com.

## Credits

The pictures are paintings by Henry Fong and artwork and frames from *Foundation*
(Apple TV+). All credit to them; this is a fan tribute, made for fun.
