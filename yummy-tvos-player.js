// Дополнение к плагину YummyAnime для Lampa на Apple TV.
//
// YummyAnime всегда просит встроенный плеер (Lampa.Player.runas('lampa')),
// который на Apple TV вылетает при перемотке. Здесь эта просьба отменяется,
// и серия открывается в плеере, выбранном в настройках Lampa («Тип плеера»).
// На других устройствах дополнение ничего не делает.
(function () {
    'use strict';

    if (window.yummy_tvos_player_ready) return;
    window.yummy_tvos_player_ready = true;

    var LIMIT = 100;
    var marks = {};
    var order = [];
    var fromYummy = false;

    function setting(name, fallback) {
        return Lampa.Storage.get(name, fallback);
    }

    function clean(url) {
        return String(url || '').split('#')[0];
    }

    function remember(url, video) {
        url = clean(url);
        if (!url || !video || !video.skips) return;
        if (!marks[url]) order.push(url);
        marks[url] = video.skips;
        while (order.length > LIMIT) delete marks[order.shift()];
    }

    // Метки YummyAnime в виде отрезков, которые Lampa передаёт плеерам tvOS.
    function segments(url) {
        var skips = marks[clean(url)];
        var marathon = String(setting('yani_marathon', false)) === 'true';
        var mode = marathon ? 'op_ed' : setting('yani_aniskip', 'off');
        if (!skips || mode === 'off') return null;
        var list = [];
        function add(mark, name) {
            var start = Number(mark && mark.time);
            var length = Number(mark && mark.length);
            if (start >= 0 && length > 0) list.push({start: start, end: start + length, name: name});
        }
        if (mode !== 'ed') add(skips.opening, 'Опенинг');
        if (mode !== 'op') add(skips.ending, 'Эндинг');
        return list.length ? {skip: list} : null;
    }

    // Адрес потока известен только после разбора страницы источника.
    function watchResolver() {
        var resolver = window.LampaYaniStreamResolver;
        if (!resolver || resolver.yummy_tvos_player) return Boolean(resolver);
        var resolve = resolver.resolve;
        resolver.yummy_tvos_player = true;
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
        return true;
    }

    function start() {
        if (!Lampa.Platform.is('apple_tv')) return;

        var runas = Lampa.Player.runas;
        var play = Lampa.Player.play;

        Lampa.Player.runas = function (need) {
            // Когда выбран сам встроенный плеер, менять нечего.
            fromYummy = need === 'lampa' && Lampa.Storage.field('player') !== 'inner';
            return runas.call(this, fromYummy ? '' : need);
        };

        Lampa.Player.play = function (data) {
            if (fromYummy && data && !data.segments) {
                var found = segments(data.url);
                if (found) data.segments = found;
            }
            fromYummy = false;
            return play.apply(this, arguments);
        };

        var tries = 0;
        var timer = setInterval(function () {
            if (watchResolver() || ++tries > 120) clearInterval(timer);
        }, 1000);
    }

    if (window.appready) start();
    else Lampa.Listener.follow('app', function (event) {
        if (event.type === 'ready') start();
    });
}());
