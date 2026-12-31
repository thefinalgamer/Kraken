/**
 * Finding a hunter from roughly what somebody typed.
 *
 * Martin typed jfl_leon into the compare box and was told nobody by that name was on
 * the board. JFL__Leon has two underscores, and at most sizes two look like one long
 * one. "the compare needs to find people easier". So the match looks at what a name
 * SAYS and not at how it is decorated:
 *
 *   - case, underscores and dashes do not count
 *   - 0 is o, and 1, i and l are one letter, because SC0TSMENN and SnoIib are real
 *   - one letter on its own only looks at how names start
 *   - the start of a name beats the middle, and both beat a near miss
 *   - a near miss is one slip in five letters or more, two in nine or more
 *
 * NEAR MISSES ARE OPTIONAL and the front page leaves them off. There, a name we do not
 * know is usually somebody who has not joined, and showing them a stranger instead of
 * the way in would be worse than saying no.
 *
 * WRITTEN AS TEXT TOO, because the same rule runs in the browser. Workers cannot turn
 * text into a function, and a bundler is free to rewrite what a function prints as, so
 * there are two copies and a test that holds them to the same answers.
 */
export function matchNames(typed, names, near) {
  var key = function (s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/0/g, 'o').replace(/[1i]/g, 'l');
  };
  /* The fewest slips that turn q into some stretch of s. */
  var slips = function (q, s) {
    var row = [], i, j, was, up;
    for (j = 0; j <= s.length; j++) row[j] = 0;
    for (i = 1; i <= q.length; i++) {
      was = row[0];
      row[0] = i;
      for (j = 1; j <= s.length; j++) {
        up = row[j];
        row[j] = Math.min(up + 1, row[j - 1] + 1, was + (q[i - 1] === s[j - 1] ? 0 : 1));
        was = up;
      }
    }
    return Math.min.apply(null, row);
  };
  var raw = String(typed).trim().toLowerCase(), q = key(raw), found = [];
  if (!q) return [];
  var room = near ? (q.length >= 9 ? 2 : q.length >= 5 ? 1 : 0) : 0;
  names.forEach(function (name, at) {
    var k = key(name), by = k.indexOf(q), score;
    if (name.toLowerCase() === raw) score = 0;
    else if (k === q) score = 1;
    else if (by === 0) score = 2;
    else if (by > 0 && q.length > 1) score = 3;
    else if (room && (score = slips(q, k)) <= room) score += 3;
    else return;
    found.push([score, at, name]);
  });
  found.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  /* A near miss is only worth offering when nothing really matched. */
  if (found.length && found[0][0] < 4) found = found.filter(function (f) { return f[0] < 4; });
  return found.map(function (f) { return f[2]; });
}

/** The same thing for the page. Change one, change both: the test compares them. */
export const MATCH_NAMES_JS = String.raw`function matchNames(typed, names, near) {
  var key = function (s) {
    return String(s).toLowerCase().replace(/[^a-z0-9]/g, '').replace(/0/g, 'o').replace(/[1i]/g, 'l');
  };
  var slips = function (q, s) {
    var row = [], i, j, was, up;
    for (j = 0; j <= s.length; j++) row[j] = 0;
    for (i = 1; i <= q.length; i++) {
      was = row[0];
      row[0] = i;
      for (j = 1; j <= s.length; j++) {
        up = row[j];
        row[j] = Math.min(up + 1, row[j - 1] + 1, was + (q[i - 1] === s[j - 1] ? 0 : 1));
        was = up;
      }
    }
    return Math.min.apply(null, row);
  };
  var raw = String(typed).trim().toLowerCase(), q = key(raw), found = [];
  if (!q) return [];
  var room = near ? (q.length >= 9 ? 2 : q.length >= 5 ? 1 : 0) : 0;
  names.forEach(function (name, at) {
    var k = key(name), by = k.indexOf(q), score;
    if (name.toLowerCase() === raw) score = 0;
    else if (k === q) score = 1;
    else if (by === 0) score = 2;
    else if (by > 0 && q.length > 1) score = 3;
    else if (room && (score = slips(q, k)) <= room) score += 3;
    else return;
    found.push([score, at, name]);
  });
  found.sort(function (a, b) { return a[0] - b[0] || a[1] - b[1]; });
  if (found.length && found[0][0] < 4) found = found.filter(function (f) { return f[0] < 4; });
  return found.map(function (f) { return f[2]; });
}`;

/**
 * Up to five hunters under the box as you type. Click one, or arrow to it and press
 * Enter. Nothing opens on an empty box: a list of everybody, drawn by the browser down
 * the whole window, is the thing this site already threw out once.
 *
 * Enter with nothing picked just sends what was typed. The server runs the same match,
 * so it finds the same hunter with or without this.
 *
 * textContent throughout: a name is only ever text.
 */
export const PICK_JS = `function pickFrom(q,people){
    var names=people.map(function(p){return p[0];}),list=document.createElement('ul'),on=-1;
    list.className='picks';list.id=q.id+'-picks';list.setAttribute('role','listbox');list.hidden=true;
    (q.closest('.fillin')||q.parentNode).appendChild(list);
    q.setAttribute('role','combobox');q.setAttribute('aria-controls',list.id);q.setAttribute('aria-expanded','false');
    function shut(){list.hidden=true;on=-1;q.setAttribute('aria-expanded','false');q.removeAttribute('aria-activedescendant');}
    function send(name){q.value=name;shut();if(q.form.requestSubmit)q.form.requestSubmit();else q.form.submit();}
    function light(to){
      var li=list.children;if(!li.length)return;
      on=(to+li.length)%li.length;
      for(var i=0;i<li.length;i++)li[i].setAttribute('aria-selected',i===on?'true':'false');
      q.setAttribute('aria-activedescendant',li[on].id);
    }
    function show(){
      var hits=q.value.trim()?matchNames(q.value,names,true).slice(0,5):[];
      list.textContent='';shut();
      if(!hits.length)return;
      hits.forEach(function(name,i){
        var li=document.createElement('li'),b=document.createElement('b'),place=people[names.indexOf(name)][1];
        li.id=list.id+i;li.setAttribute('role','option');li.setAttribute('aria-selected','false');
        b.textContent=name;li.appendChild(b);
        if(place){var s=document.createElement('span');s.textContent=place;li.appendChild(s);}
        li.addEventListener('mousedown',function(e){e.preventDefault();});
        li.addEventListener('click',function(){send(name);});
        list.appendChild(li);
      });
      list.hidden=false;q.setAttribute('aria-expanded','true');
    }
    q.addEventListener('input',show);
    q.addEventListener('focus',show);
    q.addEventListener('blur',shut);
    q.addEventListener('keydown',function(e){
      if(list.hidden)return;
      if(e.key==='ArrowDown'){e.preventDefault();light(on+1);}
      else if(e.key==='ArrowUp'){e.preventDefault();light(on<0?-1:on-1);}
      else if(e.key==='Escape')shut();
      else if(e.key==='Enter'&&on>-1){e.preventDefault();send(list.children[on].firstChild.textContent);}
    });
  }`;
