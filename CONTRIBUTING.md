# Contributing

Thank you for helping. You can write in English or Spanish.

- **Problems.** Open an issue with the steps to reproduce it, your version of Aedo and your system. `aedo-server doctor` gives useful details about the server. Read them before pasting them: they may include addresses of your network.
- **Ideas and large changes.** Open an issue first, so that nobody works on something that won't fit.
- **Small fixes.** Send the pull request directly, with one thing in each.

I especially need tests on real computers with **AMD or Intel** cards.

## Before sending a change

```sh
cd app && npm install && cd ..
./scripts/pruebas.sh --rapido
```

You need Node, [uv](https://docs.astral.sh/uv/) and Chrome. Without `--rapido` it also tests Safari and Firefox, with Podman. The [development notes](docs/desarrollo.md) explain how Aedo works inside; they are in Spanish.

Every text in the app is in English and Spanish, in `app/src/lib/i18n.ts`. If you only speak one of them, say so and I'll write the other.

## Licence

There is nothing to sign. By sending a change you confirm that you have the right to share it, and that it is published under the licence of Aedo, the [AGPL 3.0 or any later version](LICENSE), with its [permission for application stores](LICENSE-EXCEPTIONS.md). It is still yours.

## En español

Puedes escribir en español. Para un fallo, abre una incidencia con los pasos para repetirlo; para un cambio grande, pregunta antes. Pasa `./scripts/pruebas.sh --rapido` antes de enviarlo. No hay que firmar nada: lo que envíes se publica con la licencia de Aedo, incluido su permiso para las tiendas de aplicaciones, y sigue siendo tuyo.
