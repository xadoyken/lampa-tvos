// Дополнение к плагину YummyAnime для Lampa на Apple TV. Версия 3.
//
// YummyAnime всегда просит встроенный плеер (Lampa.Player.runas('lampa')),
// который на Apple TV вылетает при перемотке. Здесь эта просьба отменяется,
// и серия открывается в плеере, выбранном в настройках Lampa («Тип плеера»).
// Метки опенинга и эндинга, которые нашёл YummyAnime, передаются этому плееру.
// Вместе с ними передаётся список следующих серий той же озвучки.
// На других устройствах дополнение ничего не делает.
(function () {
    'use strict';

    if (window.yummy_tvos_player_ready) return;
    window.yummy_tvos_player_ready = true;

    var LOOKUP_LIMIT = 5000; // сколько ждать метки, мс
    var NOTICE_TIME = 1500;  // сколько показывать подсказку до запуска, мс
    var NEXT_COUNT = 5;      // сколько следующих серий передать плееру
    var NEXT_LIMIT = 5000;   // сколько ждать их ссылки, мс
    var forced = false;
    var search = null;

    function skipMode() {
        if (String(Lampa.Storage.get('yani_marathon', false)) === 'true') return 'op_ed';
        return Lampa.Storage.get('yani_aniskip', 'off');
    }

    function clock(seconds) {
        seconds = Math.round(seconds);
        var rest = seconds % 60;
        return Math.floor(seconds / 60) + ':' + (rest < 10 ? '0' : '') + rest;
    }

    function wanted(mode) {
        return {op: mode !== 'ed', ed: mode !== 'op'};
    }

    // Сразу после запуска YummyAnime сам ищет метки: у видео, у других озвучек
    // и в AniSkip. Ответы запоминаются в том же порядке доверия.
    function collect(found) {
        if (!search || !found) return;
        ['op', 'ed'].forEach(function (type) {
            if (found[type] && !search.marks[type]) search.marks[type] = found[type];
        });
        var need = wanted(search.mode);
        if ((!need.op || search.marks.op) && (!need.ed || search.marks.ed)) search.finish();
    }

    function watchMarks() {
        var skip = window.LampaYaniAniSkip;
        if (!skip) return false;
        watchStreams();
        if (skip.yummy_tvos_player) return true;
        skip.yummy_tvos_player = true;
        ['fromVideo', 'borrowed'].forEach(function (name) {
            var original = skip[name];
            if (!original) return;
            skip[name] = function () {
                var found = original.apply(this, arguments);
                if (search) search.started = true;
                collect(found);
                return found;
            };
        });
        var times = skip.times;
        skip.times = function () {
            var mine = search;
            return times.apply(this, arguments).then(function (found) {
                if (mine && mine === search) {
                    collect(found);
                    if (mine === search) mine.finish();
                }
                return found;
            });
        };
        return true;
    }

    // Запасной путь: без длительности серии YummyAnime метки не ищет, но у
    // самого видео они могут быть. Видео узнаётся по адресу его потока.
    var streams = {};
    var order = [];

    function clean(url) {
        return String(url || '').split('#')[0];
    }

    function remember(url, video) {
        url = clean(url);
        if (!url || !video || !video.skips) return;
        if (!streams[url]) order.push(url);
        streams[url] = video;
        while (order.length > 100) delete streams[order.shift()];
    }

    function watchStreams() {
        var resolver = window.LampaYaniStreamResolver;
        if (!resolver || resolver.yummy_tvos_player) return;
        resolver.yummy_tvos_player = true;
        var resolve = resolver.resolve;
        resolver.resolve = function (url, video) {
            return resolve.apply(this, arguments).then(function (result) {
                if (result && result.url) {
                    remember(result.url, video);
                    Object.keys(result.qualities || {}).forEach(function (label) {
                        var item = result.qualities[label];
                        remember(item && item.url || item, video);
                    });
                }
                return result;
            });
        };
    }

    function describe(mode, marks) {
        if (mode === 'off') return 'Пропуск выключен в настройках YummyAnime';
        var need = wanted(mode);
        var parts = [];
        if (need.op && marks.op) parts.push('опенинг ' + clock(marks.op.start) + '–' + clock(marks.op.end));
        if (need.ed && marks.ed) parts.push('эндинг ' + clock(marks.ed.start) + '–' + clock(marks.ed.end));
        return parts.length ? 'Метки переданы плееру: ' + parts.join(', ') : 'Для этой серии меток пропуска нет';
    }

    function segments(mode, marks) {
        var need = wanted(mode);
        var list = [];
        if (need.op && marks.op) list.push({start: marks.op.start, end: marks.op.end, name: 'Опенинг'});
        if (need.ed && marks.ed) list.push({start: marks.ed.start, end: marks.ed.end, name: 'Эндинг'});
        return list.length ? {skip: list} : null;
    }

    function findMarks(mode, url, done) {
        if (search) search.cancel();
        if (mode === 'off' || !watchMarks()) return done({});
        var timer;
        var current = search = {
            mode: mode,
            marks: {},
            started: false,
            cancel: function () {
                clearTimeout(timer);
                if (search === current) search = null;
            },
            finish: function () {
                if (search !== current) return;
                current.cancel();
                done(current.marks);
            }
        };
        timer = setTimeout(function () {
            // YummyAnime не начал поиск: длительность серии неизвестна.
            if (!current.started) {
                var video = streams[clean(url)];
                if (video) window.LampaYaniAniSkip.fromVideo(video, 0);
                return current.finish();
            }
            timer = setTimeout(current.finish, LOOKUP_LIMIT);
        }, 300);
    }

    function streamUrl(item) {
        var quality = item.quality && Lampa.Player.getUrlQuality ? Lampa.Player.getUrlQuality(item.quality, false) : '';
        return quality || item.url;
    }

    // Ссылка есть только у текущей серии. У остальных вместо неё функция
    // YummyAnime, которая находит поток и записывает его адрес в серию.
    var pending = 0;

    function nextEpisodes(items, data, done) {
        var index = (items || []).indexOf(data);
        var ahead = index < 0 ? [] : items.slice(index + 1, index + 1 + NEXT_COUNT);
        var finished = false;

        function finish() {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            // До первой серии без ссылки, чтобы ни одна не была пропущена.
            var ready = [];
            ahead.every(function (item) {
                if (typeof item.url !== 'string') return false;
                ready.push(item);
                return true;
            });
            done(ready);
        }

        function check() {
            if (ahead.every(function (item) { return typeof item.url === 'string'; })) finish();
        }

        var timer = setTimeout(finish, NEXT_LIMIT);
        ahead.forEach(function (item) {
            if (typeof item.url !== 'function') return;
            pending += 1;
            var settled = false;
            function settle() {
                if (settled) return;
                settled = true;
                pending -= 1;
            }
            setTimeout(settle, 30000);
            try {
                item.url(function () {
                    settle();
                    check();
                });
            } catch (error) {
                settle();
            }
        });
        check();
    }

    function playlistFor(data, episodes, mode) {
        var current = {title: data.title};
        // Lampa может сменить качество уже при запуске, адреса должны совпасть.
        Object.defineProperty(current, 'url', {
            enumerable: true,
            get: function () { return data.url; },
            set: function () {}
        });
        if (data.segments) current.segments = data.segments;
        return [current].concat(episodes.map(function (item) {
            var entry = {title: item.title, url: streamUrl(item)};
            var video = streams[clean(item.url)];
            var skip = window.LampaYaniAniSkip;
            var found = video && skip && mode !== 'off' ? segments(mode, skip.fromVideo(video, 0)) : null;
            if (found) entry.segments = found;
            return entry;
        }));
    }

    function start() {
        if (!Lampa.Platform.is('apple_tv')) return;

        var runas = Lampa.Player.runas;
        var play = Lampa.Player.play;
        var playlist = Lampa.Player.playlist;
        var close = Lampa.Player.close;
        var launch = 0;
        var items = null;

        Lampa.Player.playlist = function (list) {
            items = list;
            return playlist.apply(this, arguments);
        };

        // Если ссылка на одну из следующих серий не нашлась, YummyAnime
        // закрывает плеер. Текущей серии это мешать не должно.
        Lampa.Player.close = function () {
            if (pending > 0) return;
            return close.apply(this, arguments);
        };

        Lampa.Player.runas = function (need) {
            // Когда выбран сам встроенный плеер, менять нечего.
            forced = need === 'lampa' && Lampa.Storage.field('player') !== 'inner';
            return runas.call(this, forced ? '' : need);
        };

        Lampa.Player.play = function (data) {
            var player = this;
            var id = ++launch;
            if (!forced || !data) {
                if (search) search.cancel();
                return play.apply(player, arguments);
            }
            forced = false;
            var mode = skipMode();
            items = null;
            var marks = null;
            var episodes = null;

            function ready() {
                if (!marks || !episodes || id !== launch) return;
                var found = mode === 'off' ? null : segments(mode, marks);
                if (found && !data.segments) data.segments = found;
                if (episodes.length) data.playlist = playlistFor(data, episodes, mode);
                Lampa.Noty.show(describe(mode, marks) + '. Следующих серий в списке: ' + episodes.length);
                setTimeout(function () {
                    if (id === launch) play.call(player, data);
                }, NOTICE_TIME);
            }

            findMarks(mode, data.url, function (result) {
                marks = result;
                ready();
            });
            // YummyAnime передаёт список серий сразу после запуска.
            setTimeout(function () {
                if (id !== launch) return;
                nextEpisodes(items, data, function (result) {
                    episodes = result;
                    ready();
                });
            }, 0);
        };

        var tries = 0;
        var timer = setInterval(function () {
            if (watchMarks() || ++tries > 120) clearInterval(timer);
        }, 1000);
    }

    if (window.appready) start();
    else Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') start();
    });
}());
