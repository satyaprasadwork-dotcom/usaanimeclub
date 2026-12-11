const DAY=86400000;
function sorted(value){
  if(Array.isArray(value))return value.map(sorted);
  if(value&&typeof value==="object"){
    const out={};
    for(const key of Object.keys(value).sort())out[key]=sorted(value[key]);
    return out;
  }
  return value;
}
export function contentFingerprint(value){
  const text=JSON.stringify(sorted(value)),mask=(1n<<64n)-1n;
  let hash=0xcbf29ce484222325n;
  for(let i=0;i<text.length;i++){hash^=BigInt(text.charCodeAt(i));hash=(hash*0x100000001b3n)&mask;}
  return hash.toString(16).padStart(16,"0");
}
function articleFingerprint(item,guide){
  const raw={...item};delete raw.readerGuide;delete raw.modified;delete raw.modifiedAt;
  if(!guide)throw Error("Every article needs its corresponding editorial guide: "+item.slug);
  return contentFingerprint({article:raw,readerGuide:guide});
}
function urlsFor(item,kind){
  const out=[];
  if(kind==="articles"&&item.source)out.push(item.source);
  if(kind==="reviews"&&item.officialInstallmentUrl)out.push(item.officialInstallmentUrl);
  if(kind==="series"&&item.officialUrl)out.push(item.officialUrl);
  for(const ref of item.references||[])if(ref?.url)out.push(ref.url);
  return out;
}
function checkSourceUrls(items,kind,policy){
  const approved=new Set(policy.approvedSourceHosts.map(x=>x.toLowerCase().replace(/^www\./,"")));
  const blocked=policy.blockedSourceHosts.map(x=>x.toLowerCase().replace(/^www\./,""));
  for(const item of items)for(const source of urlsFor(item,kind)){
    const id=item.slug||item.installmentSlug;
    let url;try{url=new URL(source)}catch{throw Error("Invalid source URL in "+kind+": "+id);}
    const host=url.hostname.toLowerCase().replace(/^www\./,"");
    if(url.protocol!=="https:")throw Error("Source links must use HTTPS: "+source);
    if(blocked.some(domain=>host===domain||host.endsWith("."+domain)))throw Error("Prohibited piracy or file-sharing source host: "+host);
    if(!approved.has(host))throw Error("Unapproved source host; add it to content/policy-guardrails.json after rights review: "+host);
    if(/\.(?:mkv|mp4|m4v|avi|mov|webm|m3u8|torrent|cbz|cbr|zip|rar|jpe?g|png|gif|webp|svg)(?:$|[?#])/i.test(url.pathname+url.search+url.hash))throw Error("Direct media or archive links are prohibited: "+source);
  }
}
function approvalFor(item,kind,key,policy,baselineHash,today,current){
  const approval=policy.approvals?.[kind]?.[key];
  if(!approval||approval.fingerprint!==current)throw Error("New or edited "+kind+" item requires an owner publishing record: "+key);
  if(approval.reviewedBy!==policy.editor)throw Error("Publishing record must be signed by "+policy.editor+": "+key);
  if(!/^\d{4}-\d{2}-\d{2}$/.test(approval.reviewedOn)||approval.reviewedOn>today)throw Error("Invalid or future publishing-review date: "+key);
  if((approval.uniqueContribution||"").trim().length<160)throw Error("Record a specific, original reader benefit (160+ characters): "+key);
  if(approval.sourcesChecked!==true||approval.rightsChecked!==true)throw Error("Confirm source accuracy and media/link rights before publishing: "+key);
  if(kind==="articles"&&(item.checkedOn!==approval.reviewedOn||(!baselineHash&&item.date!==approval.reviewedOn)))throw Error("Set the article's source-check date (and new article date) to its publishing-review date: "+key);
  if(kind==="reviews"){
    const revisionDate=baselineHash?(item.updatedAt||item.publishedOn).slice(0,10):item.publishedOn;
    if(revisionDate!==approval.reviewedOn)throw Error("Set the review publish/update date to its publishing-review date: "+key);
    if(approval.reviewedOn!==item.researchCheckedOn)throw Error("Set the review researchCheckedOn date to its publishing-review date: "+key);
    if(item.reviewMode!=="firsthand"||item.firsthandConfirmed!==true||!item.watchedOrReadOn||approval.workReviewedInFull!==true)throw Error("Review pages require a real, firsthand viewing or reading before publication: "+key);
  }
  if(Date.parse(today+"T00:00:00Z")-Date.parse(approval.reviewedOn+"T00:00:00Z")>7*DAY)throw Error("Publishing approval is older than seven days; refresh it before publishing: "+key);
}
export function validateEditorialContent({articles,reviews,guides,series,policy,today=new Date().toISOString().slice(0,10)}){
  if(policy.version!==1||!policy.editor||!Array.isArray(policy.approvedSourceHosts)||!Array.isArray(policy.blockedSourceHosts)||!Number.isInteger(policy.maxContentChangesPerRollingWeek)||policy.maxContentChangesPerRollingWeek<1)throw Error("Invalid content policy guardrails");
  if(!guides||Object.keys(guides).length!==articles.length)throw Error("Every article needs one editorial guide");
  if(!Array.isArray(series))throw Error("Review series source registry is required");
  checkSourceUrls(articles,"articles",policy);checkSourceUrls(reviews,"reviews",policy);checkSourceUrls(series,"series",policy);
  const pending=[];
  for(const article of articles){
    const key=article.slug,baseline=policy.baseline.articles[key],current=articleFingerprint(article,guides[key]);
    if(current!==baseline&&current!==policy.approvals.articles[key]?.fingerprint)approvalFor(article,"articles",key,policy,baseline,today,current);
    const approval=policy.approvals.articles[key];
    if(current!==baseline&&approval?.fingerprint===current&&Date.parse(approval.reviewedOn+"T00:00:00Z")>=Date.parse(today+"T00:00:00Z")-6*DAY)pending.push(approval.reviewedOn);
  }
  for(const review of reviews){
    const key=[review.kind,review.seriesSlug,review.installmentSlug].join("/"),baseline=policy.baseline.reviews[key],current=contentFingerprint(review);
    if(current!==baseline&&current!==policy.approvals.reviews[key]?.fingerprint)approvalFor(review,"reviews",key,policy,baseline,today,current);
    const approval=policy.approvals.reviews[key];
    if(current!==baseline&&approval?.fingerprint===current&&Date.parse(approval.reviewedOn+"T00:00:00Z")>=Date.parse(today+"T00:00:00Z")-6*DAY)pending.push(approval.reviewedOn);
  }
  if(pending.length>policy.maxContentChangesPerRollingWeek)throw Error("Weekly publishing cap exceeded: "+pending.length+" items in the rolling seven-day window");
}
