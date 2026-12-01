// ==UserScript==
// @name         WebNovel Cleaner v4.0
// @namespace    WNC
// @version      4.0
// @description  WebNovel Cleaner rebuilt for FoxReplace compatibility and TTS cleanup.
// @match        *://*/*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        unsafeWindow
// ==/UserScript==


// ============================================================
// WNC v4.0 - PART 1/7
// SECTION: Core Database
// ============================================================

(function(){

"use strict";


const WNC_VERSION=4.0;

const DB_KEY="WNC_DATABASE";


const DEFAULT_DB={
    version:WNC_VERSION,
    packs:[]
};



function clone(data){
    return JSON.parse(JSON.stringify(data));
}



function today(){
    return new Date()
        .toISOString()
        .split("T")[0];
}



function saveDB(db){

    GM_setValue(
        DB_KEY,
        JSON.stringify(
            db,
            null,
            2
        )
    );

}



function migrateRule(rule,index){

    if(rule.order===undefined)
        rule.order=index+1;


    if(rule.find===undefined)
        rule.find="";


    if(rule.replace===undefined)
        rule.replace="";


    if(!rule.type)
        rule.type="whole";


    if(rule.caseSensitive===undefined)
        rule.caseSensitive=false;


    if(rule.enabled===undefined)
        rule.enabled=true;


    if(rule.lastUsed===undefined)
        rule.lastUsed=null;


    /*
        New v4 fields

        Used later by FoxReplace importer
    */

    if(!rule.htmlMode)
        rule.htmlMode="none";


    return rule;

}



function migratePack(pack,index){


    if(!pack.name)
        pack.name="Unnamed Pack";


    if(!Array.isArray(pack.urls))
        pack.urls=[];


    if(!Array.isArray(pack.rules))
        pack.rules=[];


    if(pack.order===undefined)
        pack.order=index+1;


    if(pack.enabled===undefined)
        pack.enabled=true;


    /*
        New pack controls

        Enabled:
        Master switch

        PageLoad:
        Run when page opens

        Auto:
        Run on dynamically added text
    */


    if(pack.pageLoad===undefined)
        pack.pageLoad=true;


    if(pack.auto===undefined)
        pack.auto=true;



    pack.rules=
        pack.rules.map(
            migrateRule
        );


    return pack;

}



function migrateDB(db){


    if(!db.version)
        db.version=3;


    if(!Array.isArray(db.packs))
        db.packs=[];



    db.packs=
        db.packs.map(
            migratePack
        );


    db.version=WNC_VERSION;


    return db;

}



function loadDB(){


    let data=
        GM_getValue(DB_KEY);



    if(!data){

        saveDB(DEFAULT_DB);

        return clone(DEFAULT_DB);

    }



    let db;


    try{

        db=JSON.parse(data);

    }
    catch(e){

        db=clone(DEFAULT_DB);

    }



    db=migrateDB(db);


    saveDB(db);


    return db;

}





function nextPackOrder(db){

    let max=0;


    db.packs.forEach(pack=>{

        if(pack.order>max)
            max=pack.order;

    });


    return max+1;

}





function nextRuleOrder(pack){

    let max=0;


    pack.rules.forEach(rule=>{

        if(rule.order>max)
            max=rule.order;

    });


    return max+1;

}





function createPack(name){


    let db=loadDB();


    let pack={

        name:name,

        order:
            nextPackOrder(db),

        enabled:true,

        pageLoad:true,

        auto:true,

        urls:[],

        rules:[]

    };


    db.packs.push(pack);


    saveDB(db);


    return pack;

}





function getPacks(){

    return loadDB()
        .packs
        .sort(
            (a,b)=>
            a.order-b.order
        );

}





function getPack(name){

    return loadDB()
        .packs
        .find(
            p=>p.name===name
        );

}





function updatePack(name,data){


    let db=loadDB();


    let pack=
        db.packs.find(
            p=>p.name===name
        );


    if(!pack)
        return false;


    Object.assign(
        pack,
        data
    );


    saveDB(db);


    return true;

}





function removePack(name){


    let db=loadDB();


    db.packs=
        db.packs.filter(
            p=>p.name!==name
        );


    saveDB(db);


    return true;

}





function addRule(packName,data){


    let db=loadDB();


    let pack=
        db.packs.find(
            p=>p.name===packName
        );


    if(!pack)
        return null;



    let rule={

        order:
            nextRuleOrder(pack),

        find:
            data.find||"",

        replace:
            data.replace||"",

        type:
            data.type||"whole",

        caseSensitive:
            data.caseSensitive||false,

        enabled:
            data.enabled!==false,

        htmlMode:
            data.htmlMode||"none",

        lastUsed:null

    };



    pack.rules.push(rule);


    saveDB(db);


    return rule;

}





function updateRule(packName,order,data){


    let db=loadDB();


    let pack=
        db.packs.find(
            p=>p.name===packName
        );


    if(!pack)
        return false;


    let rule=
        pack.rules.find(
            r=>r.order===order
        );


    if(!rule)
        return false;



    Object.assign(
        rule,
        data
    );


    saveDB(db);


    return true;

}





function removeRule(packName,order){


    let db=loadDB();


    let pack=
        db.packs.find(
            p=>p.name===packName
        );


    if(!pack)
        return false;



    pack.rules=
        pack.rules.filter(
            r=>r.order!==order
        );


    saveDB(db);


    return true;

}





function touchRule(packName,order){


    let db=loadDB();


    let pack=
        db.packs.find(
            p=>p.name===packName
        );


    if(!pack)
        return false;



    let rule=
        pack.rules.find(
            r=>r.order===order
        );


    if(!rule)
        return false;



    rule.lastUsed=today();


    saveDB(db);


    return true;

}





function matchSite(pattern,url){


    if(!pattern)
        return true;



    let value=
        url.toLowerCase();


    let test=
        pattern.toLowerCase();



    if(test.includes("*")){


        let regex=
            test
            .replace(
                /[.+?^${}()|[\]\\]/g,
                "\\$&"
            )
            .replace(
                /\*/g,
                ".*"
            );


        return new RegExp(
            "^"+regex+"$"
        ).test(value);

    }



    return value.includes(test);

}





function getMatchedPacks(url){


    return getPacks()
    .filter(pack=>{


        if(pack.enabled===false)
            return false;


        if(!pack.urls.length)
            return true;


        return pack.urls.some(
            site=>
            matchSite(
                site,
                url
            )
        );


    });

}





unsafeWindow.WNC=
    unsafeWindow.WNC||{};



unsafeWindow.WNC.database={

    load:loadDB,

    save:saveDB,

    migrate:migrateDB

};



unsafeWindow.WNC.packs={

    create:createPack,

    getAll:getPacks,

    get:getPack,

    update:updatePack,

    remove:removePack,

    getMatched:getMatchedPacks

};



unsafeWindow.WNC.rules={

    add:addRule,

    update:updateRule,

    remove:removeRule,

    touch:touchRule

};



window.WNC=
    unsafeWindow.WNC;



console.log(
    "WNC v4.0 PART 1 Database loaded"
);



})();
// ============================================================
// WNC v4.0
// SECTION: FoxReplace Importer
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;



function convertType(type){

    if(type==="regexp")
        return "regex";

    if(type==="text")
        return "text";

    return "whole";

}





function sameRule(a,b){

    return (

        a.find===b.find &&

        a.replace===b.replace &&

        a.type===b.type &&

        a.caseSensitive===b.caseSensitive

    );

}





function getOrCreatePack(group,db){


    let pack=
        db.packs.find(
            p=>p.name===group.name
        );



    if(pack)
        return {
            pack,
            created:false
        };



    pack={

        name:
            group.name || "Unnamed",


        order:
            db.packs.length+1,


        enabled:
            group.enabled!==false,


        pageLoad:
            true,


        observer:
            true,


        urls:
            group.urls || [],


        rules:[]

    };



    db.packs.push(pack);



    return {

        pack,

        created:true

    };

}





function importFoxReplace(data){



    if(!data || !Array.isArray(data.groups))

        return null;



    let db=
        WNC.database.load();



    let report={


        groups:
            data.groups.length,


        newPacks:0,


        mergedPacks:0,


        addedRules:0,


        skippedRules:0


    };





    data.groups.forEach(group=>{



        let result=
            getOrCreatePack(
                group,
                db
            );



        let pack=
            result.pack;



        if(result.created)

            report.newPacks++;

        else

            report.mergedPacks++;





        (group.substitutions||[])
        .forEach(sub=>{



            let rule={


                order:
                    pack.rules.length+1,


                enabled:
                    true,


                find:
                    sub.input || "",


                replace:
                    sub.output || "",


                type:
                    convertType(
                        sub.inputType
                    ),


                caseSensitive:
                    sub.caseSensitive===true,


                lastUsed:
                    null


            };





            let exists=
                pack.rules.some(
                    old=>
                    sameRule(
                        old,
                        rule
                    )
                );



            if(exists){


                report.skippedRules++;

                return;

            }





            pack.rules.push(rule);



            report.addedRules++;



        });



    });





    WNC.database.save(
        db
    );



    return report;

}





function importFoxReplaceFile(){



    let input=
        document.createElement(
            "input"
        );



    input.type="file";

    input.accept=".json";



    input.onchange=()=>{



        let file=
            input.files[0];



        if(!file)
            return;



        let reader=
            new FileReader();



        reader.onload=()=>{


            try{


                let data=
                    JSON.parse(
                        reader.result
                    );



                let report=
                    importFoxReplace(
                        data
                    );



                alert(

                    "FoxReplace Import Complete\n\n"+

                    "Groups: "
                    +report.groups+

                    "\nNew Packs: "
                    +report.newPacks+

                    "\nMerged Packs: "
                    +report.mergedPacks+

                    "\nRules Added: "
                    +report.addedRules+

                    "\nDuplicates Skipped: "
                    +report.skippedRules

                );


            }

            catch(e){


                alert(
                    "Invalid FoxReplace JSON"
                );


            }



        };



        reader.readAsText(
            file
        );



    };



    input.click();

}





WNC.foxReplace={

    import:
        importFoxReplace,

    openImport:
        importFoxReplaceFile

};



console.log(
    "WNC v4.0 FoxReplace importer loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 2/7
// SECTION: Replacement Engine + Undo
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;


let undoStack=[];

let applying=false;

let regexCache=new Map();





function escapeRegex(text){

    return String(text)
    .replace(
        /[.*+?^${}()|[\]\\]/g,
        "\\$&"
    );

}





function buildPattern(rule){


    let cacheKey=
        JSON.stringify(rule);



    if(regexCache.has(cacheKey))
        return regexCache.get(cacheKey);




    let flags=
        rule.caseSensitive
        ?
        "g"
        :
        "gi";



    let pattern=null;




    try{


        if(rule.type==="regex"){


            pattern=
                new RegExp(
                    rule.find,
                    flags
                );


        }



        else if(rule.type==="text"){


            pattern=
                new RegExp(
                    escapeRegex(
                        rule.find
                    ),
                    flags
                );


        }



        else{


            pattern=
                new RegExp(

                    "(?<![\\w-])"
                    +
                    escapeRegex(
                        rule.find
                    )
                    +
                    "(?![\\w-])",

                    flags

                );


        }



    }

    catch(e){

        pattern=null;

    }





    regexCache.set(
        cacheKey,
        pattern
    );


    return pattern;

}





function replaceValue(text,rule){


    if(!rule.find)
        return text;



    let pattern=
        buildPattern(rule);



    if(!pattern)
        return text;



    return text.replace(
        pattern,
        rule.replace
    );

}





function getActiveRules(){


    let url=
        location.hostname;



    let packs=
        WNC.packs.getMatched(
            url
        );



    let rules=[];



    packs.forEach(pack=>{


        if(pack.pageLoad===false)
            return;



        pack.rules

        .filter(
            rule=>
            rule.enabled!==false
        )


        .sort(
            (a,b)=>
            a.order-b.order
        )


        .forEach(rule=>{


            rules.push({

                pack:pack,

                rule:rule

            });


        });


    });



    return rules;

}





function getTextNodes(){


    let nodes=[];



    if(!document.body)
        return nodes;




    let walker=
        document.createTreeWalker(

            document.body,

            NodeFilter.SHOW_TEXT

        );




    while(walker.nextNode()){


        let node=
            walker.currentNode;



        let parent=
            node.parentElement;



        if(!parent)
            continue;



        if([

            "SCRIPT",

            "STYLE",

            "INPUT",

            "TEXTAREA",

            "NOSCRIPT"

        ].includes(
            parent.tagName
        ))

            continue;



        if(node.nodeValue.trim())

            nodes.push(node);


    }



    return nodes;

}





function apply(){


    if(applying)
        return;



    applying=true;


    undoStack=[];



    let rules=
        getActiveRules();




    if(!rules.length){

        applying=false;

        return;

    }




    getTextNodes()
    .forEach(node=>{


        let before=
            node.nodeValue;



        let after=
            before;




        rules.forEach(item=>{


            let changed=
                replaceValue(
                    after,
                    item.rule
                );



            if(changed!==after){


                WNC.rules.touch(

                    item.pack.name,

                    item.rule.order

                );


            }



            after=changed;



        });




        if(before!==after){



            undoStack.push({

                node:node,

                oldValue:before,

                newValue:after

            });



            node.nodeValue=
                after;


        }



    });




    applying=false;


}





function undo(){



    undoStack
    .reverse()
    .forEach(change=>{


        if(change.node){


            change.node.nodeValue=
                change.oldValue;


        }


    });



    undoStack=[];


}





function clearUndo(){

    undoStack=[];

}





function replaceSingle(text,rule){


    return replaceValue(
        text,
        rule
    );

}





WNC.replace={


    apply:apply,


    undo:undo,


    clearUndo:clearUndo,


    replaceValue:replaceSingle,


    getRules:getActiveRules


};





console.log(
    "WNC v4.0 PART 2 Replacement Engine loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 3/7
// SECTION: FoxReplace JSON Importer
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;



function convertRule(sub,index){


    return {

        order:index+1,


        find:
            sub.input||"",


        replace:
            sub.output||"",


        type:
            sub.inputType==="regexp"
            ?
            "regex"
            :
            sub.inputType==="text"
            ?
            "text"
            :
            "whole",


        caseSensitive:
            sub.caseSensitive===true,


        enabled:true,


        htmlMode:
            sub.html||"none",


        lastUsed:null

    };


}





function convertPack(group,index){



    let pack={


        name:
            group.name||
            ("Imported Pack "+(index+1)),



        order:
            index+1,



        enabled:
            group.enabled!==false,



        pageLoad:true,



        auto:
            group.mode?
            group.mode.includes("auto")
            :
            true,



        urls:
            Array.isArray(group.urls)
            ?
            group.urls.slice()
            :
            [],



        rules:
            []

    };





    if(Array.isArray(group.substitutions)){


        pack.rules=
            group.substitutions.map(
                convertRule
            );


    }




    return pack;

}





function importFoxReplace(data){



    if(!data)
        return false;



    if(!Array.isArray(data.groups)){

        console.warn(
            "Not a FoxReplace file"
        );

        return false;

    }




    let converted={


        version:4.0,


        packs:

            data.groups.map(
                convertPack
            )


    };




    return converted;

}





function mergeFoxReplace(data){



    let converted=
        importFoxReplace(data);



    if(!converted)
        return false;




    let db=
        WNC.database.load();




    converted.packs.forEach(newPack=>{


        /*
            If a pack has the same name,
            add a number instead of deleting.
        */


        let name=
            newPack.name;



        let count=1;



        while(
            db.packs.some(
                p=>p.name===newPack.name
            )
        ){

            newPack.name=
                name+
                " ("+
                count+
                ")";


            count++;

        }




        newPack.order=
            db.packs.length+1;



        db.packs.push(
            newPack
        );



    });




    WNC.database.save(
        db
    );



    return true;

}





function replaceDatabase(data){



    let converted=
        importFoxReplace(data);



    if(!converted)
        return false;



    WNC.database.save(
        converted
    );



    return true;

}





function readFile(file,callback){



    let reader=
        new FileReader();



    reader.onload=function(){


        try{


            let json=
                JSON.parse(
                    reader.result
                );


            callback(
                json
            );


        }

        catch(e){


            alert(
                "Invalid JSON file"
            );


        }


    };



    reader.readAsText(
        file
    );

}





function chooseFoxFile(mode){



    let input=
        document.createElement(
            "input"
        );



    input.type="file";

    input.accept=".json";



    input.onchange=function(){


        let file=
            input.files[0];


        if(!file)
            return;



        readFile(
            file,
            data=>{


                if(mode==="replace"){


                    if(confirm(
                        "Replace current WNC database?"
                    )){


                        replaceDatabase(
                            data
                        );


                    }


                }

                else{


                    mergeFoxReplace(
                        data
                    );


                }



            }

        );



    };



    input.click();

}





WNC.foxReplace={


    import:
        importFoxReplace,


    merge:
        mergeFoxReplace,


    replace:
        replaceDatabase,


    openFile:
        chooseFoxFile


};





console.log(
    "WNC v4.0 PART 3 FoxReplace Importer loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 4/7
// SECTION: Page Cleaner + TTS Observer
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;



let observer=null;

let running=false;





function shouldIgnore(node){


    if(!node)
        return true;



    let parent=
        node.parentElement;



    if(!parent)
        return true;



    return [

        "SCRIPT",

        "STYLE",

        "INPUT",

        "TEXTAREA",

        "NOSCRIPT",

        "CODE"

    ].includes(
        parent.tagName
    );

}





function cleanTextNode(node){


    if(!node)
        return;



    if(shouldIgnore(node))
        return;



    let before=
        node.nodeValue;



    if(!before.trim())
        return;



    let after=
        before;




    WNC.replace
    .getRules()
    .forEach(item=>{


        after=
            WNC.replace.replaceValue(
                after,
                item.rule
            );



    });





    if(after!==before){


        node.nodeValue=
            after;


    }


}





function scanNode(node){



    if(!node)
        return;



    if(node.nodeType===Node.TEXT_NODE){


        cleanTextNode(
            node
        );


        return;

    }





    if(!node.querySelectorAll)
        return;




    let walker=
        document.createTreeWalker(

            node,

            NodeFilter.SHOW_TEXT

        );



    let list=[];



    while(walker.nextNode()){

        list.push(
            walker.currentNode
        );

    }





    list.forEach(
        cleanTextNode
    );

}





function cleanPage(){


    if(!document.body)
        return;



    let walker=
        document.createTreeWalker(

            document.body,

            NodeFilter.SHOW_TEXT

        );



    let nodes=[];



    while(walker.nextNode()){


        nodes.push(
            walker.currentNode
        );


    }



    nodes.forEach(
        cleanTextNode
    );


}





function startObserver(){



    if(observer)
        return;



    if(!document.body)
        return;




    observer=
        new MutationObserver(
            mutations=>{


                if(running)
                    return;



                running=true;



                mutations.forEach(
                    mutation=>{


                        mutation
                        .addedNodes
                        .forEach(
                            node=>{


                                let packs=
                                    WNC.packs.getMatched(
                                        location.hostname
                                    );



                                let autoEnabled=
                                    packs.some(
                                        pack=>
                                        pack.auto!==false
                                    );



                                if(autoEnabled)

                                    scanNode(
                                        node
                                    );


                            }

                        );


                    }

                );



                running=false;



            }

        );





    observer.observe(

        document.body,

        {

            childList:true,

            subtree:true

        }

    );


}





function stopObserver(){



    if(observer){


        observer.disconnect();


        observer=null;


    }


}





function restart(){


    stopObserver();


    startObserver();


}





WNC.cleaner={


    cleanPage:
        cleanPage,


    start:
        startObserver,


    stop:
        stopObserver,


    restart:
        restart

};





// Wait until chapter text exists

if(document.readyState==="loading"){


    window.addEventListener(
        "load",
        ()=>{


            setTimeout(
                cleanPage,
                1000
            );


            startObserver();


        },

        {
            once:true
        }

    );


}

else{


    setTimeout(
        cleanPage,
        1000
    );


    startObserver();


}





console.log(
    "WNC v4.0 PART 4 Cleaner loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 5/7
// SECTION: Editor UI
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;


let panel=null;

let currentPack=null;

let currentTab="rules";





function makeButton(text,action){

    let b=
        document.createElement(
            "button"
        );

    b.textContent=text;

    b.onclick=action;

    return b;

}





function createPanel(title){



    let box=
        document.createElement(
            "div"
        );



    box.style.cssText=`

        position:fixed;
        top:50px;
        left:50%;
        transform:translateX(-50%);
        width:900px;
        max-height:80vh;
        overflow:auto;
        z-index:999999;
        background:#222;
        color:white;
        border:1px solid #777;
        padding:10px;
        font:13px Arial;

    `;



    box.innerHTML=

    `

    <b>${title}</b>

    <button id="close"
    style="float:right">
    X
    </button>

    <hr>

    <div id="content"></div>

    `;



    box.querySelector(
        "#close"
    ).onclick=()=>{

        box.remove();

        panel=null;

    };



    document.body.appendChild(
        box
    );


    return box;

}





function openEditor(){


    if(panel)
        panel.remove();



    panel=
        createPanel(
            "WNC Pack Editor"
        );



    renderPacks();

}





function renderPacks(){


    let content=
        panel.querySelector(
            "#content"
        );


    content.innerHTML="";



    let add=
        makeButton(
            "New Pack",
            ()=>{


                let name=
                    prompt(
                        "Pack name?"
                    );


                if(name){

                    WNC.packs.create(
                        name
                    );


                    renderPacks();

                }


            }

        );



    content.appendChild(
        add
    );



    let table=
        document.createElement(
            "table"
        );



    table.border=1;



    table.innerHTML=

    `

    <tr>

    <th>Enabled</th>

    <th>Page Load</th>

    <th>Auto</th>

    <th>Pack</th>

    <th>Delete</th>

    </tr>

    `;



    WNC.packs
    .getAll()
    .forEach(pack=>{


        let row=
            document.createElement(
                "tr"
            );



        let enabled=
            checkbox(
                pack.enabled,
                value=>{

                    WNC.packs.update(
                        pack.name,
                        {
                            enabled:value
                        }
                    );

                }

            );



        let pageLoad=
            checkbox(
                pack.pageLoad,
                value=>{

                    WNC.packs.update(
                        pack.name,
                        {
                            pageLoad:value
                        }
                    );

                }

            );



        let auto=
            checkbox(
                pack.auto,
                value=>{

                    WNC.packs.update(
                        pack.name,
                        {
                            auto:value
                        }
                    );

                }

            );



        row.appendChild(
            cell(enabled)
        );


        row.appendChild(
            cell(pageLoad)
        );


        row.appendChild(
            cell(auto)
        );



        let name=
            document.createElement(
                "td"
            );


        name.textContent=
            pack.name;



        name.style.cursor=
            "pointer";



        name.onclick=()=>{


            currentPack=
                pack.name;


            openRules();


        };



        row.appendChild(
            name
        );



        let del=
            makeButton(
                "X",
                ()=>{


                    if(confirm(
                        "Delete pack?"
                    )){


                        WNC.packs.remove(
                            pack.name
                        );


                        renderPacks();

                    }


                }

            );



        row.appendChild(
            cell(del)
        );



        table.appendChild(
            row
        );



    });



    content.appendChild(
        table
    );


}





function checkbox(value,change){


    let box=
        document.createElement(
            "input"
        );


    box.type="checkbox";


    box.checked=
        value!==false;



    box.onchange=()=>{

        change(
            box.checked
        );

    };



    return box;

}





function cell(value){


    let td=
        document.createElement(
            "td"
        );


    td.appendChild(
        value
    );


    return td;

}





function openRules(){



    panel.innerHTML="";



    let back=
        makeButton(
            "< Back",
            openEditor
        );



    panel.appendChild(
        back
    );



    panel.appendChild(
        document.createElement(
            "hr"
        )
    );



    let title=
        document.createElement(
            "b"
        );


    title.textContent=
        currentPack;



    panel.appendChild(
        title
    );



    panel.appendChild(
        document.createElement(
            "br"
        )
    );



    renderRules();

}





function renderRules(){



    let pack=
        WNC.packs.get(
            currentPack
        );



    let add=
        makeButton(
            "Add Rule",
            ()=>{


                let find=
                    prompt(
                        "Find text"
                    );


                let replace=
                    prompt(
                        "Replace with"
                    );



                if(find!==null){

                    WNC.rules.add(
                        currentPack,
                        {

                            find:find,

                            replace:
                                replace||"",

                            type:"whole"

                        }

                    );


                    openRules();

                }


            }

        );



    panel.appendChild(
        add
    );



    let table=
        document.createElement(
            "table"
        );



    table.border=1;



    table.innerHTML=

    `

    <tr>

    <th>Find</th>

    <th>Replace</th>

    <th>Type</th>

    <th>Case</th>

    <th>Delete</th>

    </tr>

    `;



    pack.rules.forEach(rule=>{


        let row=
            document.createElement(
                "tr"
            );



        row.innerHTML=

        `

        <td>${rule.find}</td>

        <td>${rule.replace}</td>

        <td>${rule.type}</td>

        <td>${rule.caseSensitive?"S":"I"}</td>

        `;



        let del=
            makeButton(
                "X",
                ()=>{

                    WNC.rules.remove(
                        currentPack,
                        rule.order
                    );


                    openRules();

                }

            );



        row.appendChild(
            cell(del)
        );



        table.appendChild(
            row
        );



    });



    panel.appendChild(
        table
    );

}





WNC.editor={

    open:openEditor

};





console.log(
    "WNC v4.0 PART 5 Editor loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 6/7
// SECTION: Scanner + Inspector + Diagnostics
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;


let toolPanel=null;





function createTool(title){


    if(toolPanel)
        toolPanel.remove();



    toolPanel=
        document.createElement(
            "div"
        );



    toolPanel.style.cssText=`

    position:fixed;
    top:60px;
    left:50%;
    transform:translateX(-50%);
    width:850px;
    max-height:80vh;
    overflow:auto;
    z-index:999999;
    background:#222;
    color:white;
    border:1px solid #777;
    padding:10px;
    font:13px Arial;

    `;



    toolPanel.innerHTML=

    `

    <b>${title}</b>

    <button id="close"
    style="float:right">
    X
    </button>

    <hr>

    <div id="body"></div>

    `;



    toolPanel
    .querySelector(
        "#close"
    )
    .onclick=()=>{

        toolPanel.remove();

        toolPanel=null;

    };



    document.body.appendChild(
        toolPanel
    );


    return toolPanel
    .querySelector(
        "#body"
    );

}





// ============================================================
// SCANNER
// ============================================================


function scanPage(){


    let text=
        document.body.innerText||
        "";



    let found=[];



    WNC.replace
    .getRules()
    .forEach(item=>{


        if(!item.rule.find)
            return;



        let pattern=
            WNC.replace
            .replaceValue;



        let test=
            text;



        let changed=
            pattern(
                test,
                item.rule
            );



        if(changed!==test){


            found.push({

                pack:
                    item.pack.name,


                find:
                    item.rule.find,


                replace:
                    item.rule.replace


            });


        }



    });



    return found;

}





function openScanner(){


    let body=
        createTool(
            "WNC Scanner"
        );



    let button=
        document.createElement(
            "button"
        );


    button.textContent=
        "Scan Page";



    button.onclick=()=>{


        let results=
            scanPage();



        output.innerHTML="";



        results.forEach(r=>{


            output.innerHTML+=

            `

            <hr>

            Pack:
            ${r.pack}

            <br>

            Find:
            ${r.find}

            <br>

            Replace:
            ${r.replace}

            `;


        });



    };



    body.appendChild(
        button
    );



    let output=
        document.createElement(
            "div"
        );



    body.appendChild(
        output
    );



}





// ============================================================
// INSPECTOR
// ============================================================


function openInspector(){



    let body=
        createTool(
            "WNC Rule Inspector"
        );



    let table=
        document.createElement(
            "table"
        );



    table.border=1;



    table.innerHTML=

    `

    <tr>

    <th>Pack</th>

    <th>URL</th>

    <th>Rules</th>

    </tr>

    `;



    WNC.packs
    .getMatched(
        location.hostname
    )
    .forEach(pack=>{


        let row=
            document.createElement(
                "tr"
            );



        row.innerHTML=

        `

        <td>${pack.name}</td>

        <td>
        ${pack.urls.join(", ")}
        </td>

        <td>
        ${pack.rules.length}
        </td>

        `;



        table.appendChild(
            row
        );



    });



    body.appendChild(
        table
    );

}





// ============================================================
// DIAGNOSTICS
// ============================================================


function checkDatabase(){


    let report=[];



    let db=
        WNC.database.load();



    let packCount=0;

    let ruleCount=0;

    let badRegex=0;

    let empty=0;




    db.packs.forEach(pack=>{


        packCount++;



        pack.rules.forEach(rule=>{


            ruleCount++;



            if(!rule.find)
                empty++;



            if(rule.type==="regex"){


                try{


                    new RegExp(
                        rule.find
                    );


                }

                catch(e){


                    badRegex++;


                    report.push(

                    "Bad regex: "
                    +
                    rule.find

                    );


                }


            }



        });



    });




    report.unshift(

        "Packs: "
        +
        packCount

        +

        "\nRules: "
        +
        ruleCount

        +

        "\nEmpty rules: "
        +
        empty

        +

        "\nBad regex: "
        +
        badRegex

    );



    return report.join(
        "\n"
    );

}





function openDiagnostics(){


    let body=
        createTool(
            "WNC Diagnostics"
        );



    let run=
        document.createElement(
            "button"
        );



    run.textContent=
        "Run Check";



    let output=
        document.createElement(
            "pre"
        );



    run.onclick=()=>{


        output.textContent=
            checkDatabase();


    };



    body.appendChild(
        run
    );



    body.appendChild(
        output
    );

}





WNC.scanner={

    open:
        openScanner,

    scan:
        scanPage

};



WNC.inspector={

    open:
        openInspector

};



WNC.diagnostics={

    open:
        openDiagnostics,

    check:
        checkDatabase

};





console.log(
    "WNC v4.0 PART 6 Tools loaded"
);



})();
// ============================================================
// WNC v4.0 - PART 7/7
// SECTION: Initialization + Menu + Import Export
// ============================================================

(function(){

"use strict";


const WNC=unsafeWindow.WNC;





function download(data,name){



    let blob=
        new Blob(

            [

            JSON.stringify(
                data,
                null,
                2
            )

            ],

            {
                type:
                "application/json"
            }

        );



    let url=
        URL.createObjectURL(
            blob
        );



    let link=
        document.createElement(
            "a"
        );



    link.href=url;

    link.download=name;



    document.body.appendChild(
        link
    );



    link.click();



    link.remove();



    URL.revokeObjectURL(
        url
    );

}





function exportDatabase(){


    download(

        WNC.database.load(),

        "WNC-backup.json"

    );


}





function chooseImport(merge){



    let input=
        document.createElement(
            "input"
        );



    input.type="file";

    input.accept=".json";



    input.onchange=()=>{


        let file=
            input.files[0];



        if(!file)
            return;



        let reader=
            new FileReader();



        reader.onload=()=>{


            try{


                let data=
                    JSON.parse(
                        reader.result
                    );



                if(merge){


                    WNC.foxReplace.merge(
                        data
                    );


                    alert(
                        "FoxReplace packs merged"
                    );


                }

                else{


                    WNC.foxReplace.replace(
                        data
                    );


                    alert(
                        "FoxReplace database imported"
                    );


                }



            }

            catch(e){


                alert(
                    "Invalid JSON file"
                );


            }



        };



        reader.readAsText(
            file
        );



    };



    input.click();

}





function addMenu(name,action){


    GM_registerMenuCommand(

        name,

        action

    );


}





addMenu(

    "WNC - Apply",

    ()=>{

        WNC.replace.apply();

    }

);





addMenu(

    "WNC - Undo",

    ()=>{

        WNC.replace.undo();

    }

);





addMenu(

    "WNC - Editor",

    ()=>{

        WNC.editor.open();

    }

);





addMenu(

    "WNC - Scanner",

    ()=>{

        WNC.scanner.open();

    }

);





addMenu(

    "WNC - Inspector",

    ()=>{

        WNC.inspector.open();

    }

);





addMenu(

    "WNC - Diagnostics",

    ()=>{

        WNC.diagnostics.open();

    }

);





addMenu(

    "WNC - Import FoxReplace",

    ()=>{

        chooseImport(false);

    }

);





addMenu(

    "WNC - Merge FoxReplace",

    ()=>{

        chooseImport(true);

    }

);





addMenu(

    "WNC - Export Backup",

    ()=>{

        exportDatabase();

    }

);







WNC.version=
    "4.0";





console.log(
    "WNC v4.0 COMPLETE"
);





})();