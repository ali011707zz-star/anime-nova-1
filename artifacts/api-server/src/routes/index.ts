import { Router, type IRouter } from "express";
import healthRouter    from "./health";
import animeRouter     from "./anime";
import animationRouter from "./animation.js";
import reportRouter    from "./report";
import configRouter    from "./config";
import dubbedRouter    from "./dubbed";
import sanimeRouter   from "./sanime";
import adsRouter      from "./ads";
import sourceCatalogRouter from "./sourceCatalog.js";
import pushRouter from "./push.js";
import mangaRouter from "./manga.js";
import discoverRouter from "./discover.js";
import partyRouter from "./party.js";
import unifiedSearchRouter from "./unifiedSearch.js";
import wallpapersRouter from "./wallpapers.js";
import ostsRouter from "./osts.js";

const router: IRouter = Router();

router.use(configRouter);
router.use(healthRouter);
router.use(animeRouter);
router.use(animationRouter);
router.use(dubbedRouter);
router.use(sanimeRouter);
router.use(reportRouter);
router.use(adsRouter);
router.use(sourceCatalogRouter);
router.use(pushRouter);
router.use(mangaRouter);
router.use(discoverRouter);
router.use(partyRouter);
router.use(unifiedSearchRouter);
router.use(wallpapersRouter);
router.use(ostsRouter);

export default router;
